import { isPlainObject, TemplatePath } from "@11ty/eleventy-utils";

import Template from "./Template.js";
import TemplateCollection from "./TemplateCollection.js";
import { renderPreview } from "./TemplatePreview.js";
import ErrorUtil from "./Errors/ErrorUtil.js";
import BaseError from "./Errors/BaseError.js";
import UsingCircularTemplateContentReferenceError from "./Errors/UsingCircularTemplateContentReferenceError.js";
import DuplicatePermalinkOutputError from "./Errors/DuplicatePermalinkOutputError.js";
import TemplateData from "./Data/TemplateData.js";
import GlobalDependencyMap from "./GlobalDependencyMap.js";
import { ResolveConfigurationData } from "./Data/ResolveConfigurationData.js";
import { withoutTracking } from "./Data/InternalReads.js";
import { createDebug } from "./Util/DebugLogUtil.js";
import { isGlobMatch } from "./Util/GlobMatcher.js";
import { disabledCollections, getDisabledCollectionsError } from "./Util/DisabledCollections.js";
import { EDITING_FLAG } from "./Data/Editable.js";
import { generateEditableMap } from "./Data/EditableMap.js";
import { mergeCollectionLocations } from "./Data/TemplateLocations.js";

const debug = createDebug("TemplateMap");

// These template URL filenames are allowed to exclude file extensions
const EXTENSIONLESS_URL_ALLOWLIST = [
	"/_redirects", // Netlify specific
	"/.htaccess", // Apache
	"/_headers", // Cloudflare
];

// must match TemplateDepGraph
const SPECIAL_COLLECTION_NAMES = {
	keys: "[keys]",
	all: "all",
};

class TemplateMap {
	#dependencyMapInitialized = false;
	#templateData;
	// Config collection name to the parts of the collection API it read
	#userConfigCollectionReads = new Map();
	#staleUserConfigCollectionNames = new Set();
	#ignoredDeferUserConfigCollectionNames = new Set();

	constructor(eleventyConfig) {
		if (!eleventyConfig || eleventyConfig.constructor.name !== "TemplateConfig") {
			throw new Error("Missing or invalid `eleventyConfig` argument.");
		}
		this.eleventyConfig = eleventyConfig;
		this.map = [];
		this.inputPathMap = new Map(); // NEW: O(1) lookup Map for performance
		this.absoluteInputPaths = new Map();
		this.collectionsData = null;
		this.cached = false;
		this.collection = new TemplateCollection();
		eleventyConfig.queryRegistry.setTemplateMap(this);
	}

	set userConfig(config) {
		this._userConfig = config;
	}

	get userConfig() {
		if (!this._userConfig) {
			// TODO use this.config for this, need to add collections to mergeable props in userconfig
			this._userConfig = this.eleventyConfig.userConfig;
		}

		return this._userConfig;
	}

	get config() {
		if (!this._config) {
			this._config = this.eleventyConfig.getConfig();
		}
		return this._config;
	}

	setTemplateData(templateData) {
		this.#templateData = templateData;
	}

	get #collectionsDisabled() {
		return this.config.features?.collections === false;
	}

	async add(template) {
		if (!template) {
			return;
		}

		let data = await template.getData();
		// Layouts load data too, but only pages record their reads
		template.trackGlobalDataReads(data);

		let map = await template.getTemplateMapEntry(data);
		let { skippedVia } = await template.runPreprocessors(data);

		if (!map || skippedVia) {
			return;
		}

		this.map.push(map);
		this.#addToInputPathMap(map); // NEW: Add to lookup Map for O(1) access
	}

	getMap() {
		return this.map;
	}

	#addToInputPathMap(mapEntry) {
		// Store under absolute path
		this.inputPathMap.set(this.#getAbsoluteInputPath(mapEntry.inputPath), mapEntry);
	}

	// Looked up many times per template, and `absolutePath` is slow
	#getAbsoluteInputPath(inputPath) {
		let absoluteInputPath = this.absoluteInputPaths.get(inputPath);
		if (!absoluteInputPath) {
			absoluteInputPath = TemplatePath.absolutePath(inputPath);
			this.absoluteInputPaths.set(inputPath, absoluteInputPath);
		}
		return absoluteInputPath;
	}

	getTagTarget(str) {
		if (str === "collections") {
			// special, means targeting `collections` specifically
			return SPECIAL_COLLECTION_NAMES.keys;
		}

		if (str.startsWith("collections.")) {
			return str.slice("collections.".length);
		}

		// Fixes #2851
		if (str.startsWith("collections['") || str.startsWith('collections["')) {
			return str.slice("collections['".length, -2);
		}
	}

	getPaginationTagTarget(entry) {
		if (typeof entry.data.pagination?.data === "string") {
			return this.getTagTarget(entry.data.pagination.data);
		}
	}

	#addEntryToGlobalDependencyGraph(entry) {
		let consumes = [];
		consumes.push(this.getPaginationTagTarget(entry));

		let importData = ResolveConfigurationData.getValue(entry.data, this.config.keys.import);
		if (Array.isArray(importData?.collections)) {
			for (let tag of importData.collections) {
				consumes.push(tag);
			}
		}

		// Important: consumers must come before publishers

		// TODO it’d be nice to set the dependency relationship for addCollection here
		// But collections are not yet populated (they populate after template order)
		// Computed `tags` reading pagination data resolve per page, so this read is expected to miss them, Issue #1952
		let publishes = [];
		if (this.#collectionsDisabled) {
			let consumed = consumes.filter(Boolean);
			if (consumed.length > 0) {
				throw getDisabledCollectionsError(
					`${entry.inputPath} consumes collections (${consumed.join(", ")}) via \`pagination.data\` or \`${this.config.keys.import}.collections\`.`,
				);
			}
		} else {
			publishes = withoutTracking(() =>
				TemplateData.getIncludedCollectionNames(entry.data, this.config.keys.tags),
			);
		}

		this.config.uses.addNewNodeRelationships(entry.inputPath, consumes, publishes);

		this.eleventyConfig.queryRegistry.addToGraph(entry.inputPath, this.config.uses);
	}

	addAllToGlobalDependencyGraph() {
		this.#dependencyMapInitialized = true;

		// Should come before individual entry additions
		this.config.uses.initializeUserConfigurationApiCollections();

		for (let entry of this.map) {
			this.#addEntryToGlobalDependencyGraph(entry);
		}
	}

	async setCollectionByTagName(tagName) {
		if (this.isUserConfigCollectionName(tagName)) {
			// async
			this.collectionsData[tagName] = await this.getUserConfigCollection(tagName);
		} else {
			this.collectionsData[tagName] = this.getTaggedCollection(tagName);
		}

		let precompiled = this.config.precompiledCollections;
		if (precompiled?.[tagName]) {
			if (
				tagName === "all" ||
				!Array.isArray(this.collectionsData[tagName]) ||
				this.collectionsData[tagName].length === 0
			) {
				this.collectionsData[tagName] = precompiled[tagName];
			}
		}
	}

	// TODO(slightlyoff): major bottleneck
	async initDependencyMap(fullTemplateOrder) {
		// Temporary workaround for async constructor work in templates
		// Issue #3170 #3870
		this.#ignoreDeferForPaginatedCollections();

		this.collection.tagsKey = this.config.keys.tags;

		let inputPathSet = new Set(fullTemplateOrder);
		await Promise.all(
			this.map
				.filter(({ inputPath }) => {
					return inputPathSet.has(inputPath);
				})
				.map(({ template }) => {
					// This also happens for layouts in TemplateContent->compile
					return template.asyncTemplateInitialization();
				}),
		);

		for (let depEntry of fullTemplateOrder) {
			if (GlobalDependencyMap.isCollection(depEntry)) {
				if (this.#collectionsDisabled) {
					continue;
				}

				let tagName = GlobalDependencyMap.getTagName(depEntry);
				// [keys] should initialize `all`
				if (tagName === SPECIAL_COLLECTION_NAMES.keys) {
					await this.setCollectionByTagName("all");

					// Deferred collections must exist before templates that consume `collections`
					for (let name of this.getUserConfigCollectionNames()) {
						if (this.isDeferredUserConfigCollectionName(name)) {
							await this.setCollectionByTagName(name);
						}
					}
					// [NAME] is special and implied (e.g. [keys])
				} else if (
					!tagName.startsWith("[") &&
					!tagName.endsWith("]") &&
					!this.isDeferredUserConfigCollectionName(tagName)
				) {
					// is a tag (collection) entry
					await this.setCollectionByTagName(tagName);
				}
				continue;
			}

			// is a template entry
			let map = this.getMapEntryForInputPath(depEntry);
			this.eleventyConfig.queryRegistry.populate(map.inputPath);
			await this.#initDependencyMapEntry(map);
		}

		if (this.#collectionsDisabled) {
			return;
		}

		// Per-page tags (e.g. computed from pagination data) aren’t in the dependency graph, Issue #1952
		for (let tagName of this.collection.getTagNames()) {
			if (!this.isUserConfigCollectionName(tagName)) {
				await this.setCollectionByTagName(tagName);
			}
		}

		this.#checkTagCaseCollisions();
	}

	// Tags that differ only by case create separate collections, which often collide once slugified
	#checkTagCaseCollisions() {
		if (this.userConfig?.checkErrorReporting("tagCaseCollisions", "allow")) {
			return;
		}

		let groups = new Map();
		for (let tagName of this.collection.getTagNames()) {
			let key = tagName.toLowerCase();
			if (!groups.has(key)) {
				groups.set(key, []);
			}
			groups.get(key).push(tagName);
		}

		let messages = [];
		for (let tagNames of groups.values()) {
			if (tagNames.length < 2) {
				continue;
			}

			let details = tagNames.map((tagName) => {
				let inputPaths = new Set(
					this.collection.getFilteredByTag(tagName).map((item) => item.inputPath),
				);
				return `\`${tagName}\` (${Array.from(inputPaths).join(", ")})`;
			});
			messages.push(
				`tags that differ only by case create separate collections: ${details.join(", ")}`,
			);
		}

		if (messages.length === 0) {
			return;
		}

		if (!this.userConfig?.checkErrorReporting("tagCaseCollisions", "warn")) {
			throw new Error(
				`${messages.join("\n")}\nTo downgrade this to a warning, use \`$config.configureErrorReporting({ tagCaseCollisions: "warn" })\` (or \`"allow"\` to skip this check).`,
			);
		}

		for (let message of messages) {
			this.logger?.warn(`Warning: ${message}`);
		}
	}

	async #initDependencyMapEntry(map) {
		try {
			map._pages = await map.template.getTemplates(map.data);
		} catch (e) {
			throw new Error("Error generating template page(s) for " + map.inputPath + ".", { cause: e });
		}

		if (map._pages.length === 0) {
			// Reminder: a serverless code path was removed here.
		} else {
			let counter = 0;
			for (let page of map._pages) {
				// Copy outputPath to map entry
				// This is no longer used internally, just for backwards compatibility
				// Error added in v3 for https://github.com/11ty/eleventy/issues/3183
				if (map.data.pagination) {
					if (!Object.prototype.hasOwnProperty.call(map, "outputPath")) {
						Object.defineProperty(map, "outputPath", {
							get() {
								throw new Error(
									"Internal error: `.outputPath` on a paginated map entry is not consistent. Use `_pages[…].outputPath` instead.",
								);
							},
						});
					}
				} else if (!Object.prototype.hasOwnProperty.call(map, "outputPath")) {
					// Live, computed data can resolve it after collections, Issue #1469
					Object.defineProperty(map, "outputPath", {
						enumerable: true,
						get: () => page.outputPath,
					});
				}

				if (counter === 0 || map.data.pagination?.addAllPagesToCollections) {
					if (
						!this.#collectionsDisabled &&
						ResolveConfigurationData.getValue(
							map.data,
							ResolveConfigurationData.EXCLUDE_FROM_COLLECTIONS_KEY,
						) !== true
					) {
						// is in *some* collections
						this.#checkForStaleUserConfigCollections(map, page);
						this.collection.add(page);
					}
				}

				counter++;
			}
		}
	}

	getTemplateOrder() {
		// 1. Templates that don’t use Pagination
		// 2. Pagination templates that consume config API collections
		// 3. Pagination templates consuming `collections`
		// 4. Pagination templates consuming `collections.all`
		let fullTemplateOrder = this.config.uses.getTemplateOrder();

		return fullTemplateOrder
			.map((entry) => {
				if (GlobalDependencyMap.isCollection(entry)) {
					return entry;
				}

				let inputPath = TemplatePath.addLeadingDotSlash(entry);
				if (!this.hasMapEntryForInputPath(inputPath)) {
					return false;
				}
				return inputPath;
			})
			.filter(Boolean);
	}

	mergeDataCascadeLocations() {
		mergeCollectionLocations(this.#templateData, this.collectionsData);
	}

	async cache() {
		if (!this.#dependencyMapInitialized) {
			this.addAllToGlobalDependencyGraph();
		}

		this.collectionsData = {};

		let collections = this.#collectionsDisabled ? disabledCollections : this.collectionsData;
		for (let entry of this.map) {
			entry.data.collections = collections;
		}

		let fullTemplateOrder = this.getTemplateOrder();
		debug(
			"Rendering templates in order (%o concurrency): %O",
			this.userConfig.getConcurrency(),
			fullTemplateOrder,
		);

		await this.initDependencyMap(fullTemplateOrder);
		this.eleventyConfig.queryRegistry.populateAll();
		await this.resolveRemainingComputedData();
		this.mergeDataCascadeLocations();

		let orderedPaths = this.#removeTagsFromTemplateOrder(fullTemplateOrder);

		let orderedMap = orderedPaths.map((inputPath) => {
			return this.getMapEntryForInputPath(inputPath);
		});

		if (this.eleventyConfig.isWatchOrServe()) {
			this.eleventyConfig.transformCache?.setUrls(this.generateInputUrlContentMap(orderedMap));
		}

		await this.config.events.emitLazy("buildawesome.contentmap", () => {
			return {
				inputPathToUrl: this.generateInputUrlContentMap(orderedMap),
				urlToInputPath: this.generateUrlMap(orderedMap),
			};
		});

		await this.runDataSchemas(orderedMap);
		await this.populateContentDataInMap(orderedMap);

		this.populateCollectionsWithContent();
		this.cached = true;

		this.checkForDuplicatePermalinks();
		this.checkForMissingFileExtensions();

		await this.config.events.emitLazy("buildawesome.layouts", () => this.generateLayoutsMap());

		if (this.config.experimentalFlags?.includes(EDITING_FLAG)) {
			await this.config.events.emitLazy("buildawesome.editable", async () => ({
				...(await generateEditableMap(orderedMap, { config: this.config, logger: this.logger })),
				renderPage: (url, body, options) => this.renderPagePreview(url, body, options),
				renderMarkdown: (markdown, file) => this.renderMarkdownPreview(markdown, file),
				engineOverrideKey: this.config.keys.engineOverride,
				pathPrefix: this.config.pathPrefix,
			}));
		}
	}

	// The site’s own Markdown library, without the template language that runs before it
	async renderMarkdownPreview(markdown, file) {
		let engine = await this.extensionMap.engineManager.getEngine("md", this.extensionMap);
		let render = await engine.compile(markdown, file);
		return render({});
	}

	// A body as the page at `url` renders it, without its layout: `undefined` for a page this build didn’t have
	async renderPagePreview(url, body, options) {
		for (let entry of this.getMap()) {
			let page = entry._pages?.find((page) => page.url === url);
			if (page) {
				return renderPreview(entry.template, page, body, options);
			}
		}
	}

	generateInputUrlContentMap(orderedMap) {
		let entries = {};
		for (let entry of orderedMap) {
			entries[entry.inputPath] = entry._pages.map((entry) => entry.url);
		}
		return entries;
	}

	generateUrlMap(orderedMap) {
		let entries = {};
		for (let entry of orderedMap) {
			for (let page of entry._pages) {
				// duplicate urls throw an error, so we can return non array here
				entries[page.url] = {
					inputPath: entry.inputPath,
					groupNumber: page.groupNumber,
				};
			}
		}
		return entries;
	}

	hasMapEntryForInputPath(inputPath) {
		return Boolean(this.getMapEntryForInputPath(inputPath));
	}

	getMapEntryForInputPath(inputPath) {
		return this.inputPathMap.get(this.#getAbsoluteInputPath(inputPath));
	}

	#removeTagsFromTemplateOrder(maps) {
		return maps.filter((dep) => !GlobalDependencyMap.isCollection(dep));
	}

	async runDataSchemas(orderedMap) {
		for (let map of orderedMap) {
			if (!map._pages) {
				continue;
			}

			for (let pageEntry of map._pages) {
				// Data Schema callback #879
				let dataSchemaCallback = ResolveConfigurationData.getValue(
					pageEntry.data,
					this.config.keys.dataSchema,
				);
				if (dataSchemaCallback !== undefined && typeof dataSchemaCallback === "function") {
					try {
						await dataSchemaCallback(pageEntry.data);
					} catch (e) {
						let dataSchemaLocation = ResolveConfigurationData.getEligibleLocations(
							this.config.keys.dataSchema,
						);
						throw new BaseError(
							`Error in the data schema for: ${map.inputPath} (via \`${dataSchemaLocation.join("` or `")}\`)`,
							e,
						);
					}
				}
			}
		}
	}

	async populateContentDataInMap(orderedMap) {
		let usedTemplateContentTooEarlySet = new Set();

		// Note that empty pagination templates will be skipped here as not renderable
		let filteredMap = orderedMap.filter((entry) => entry.template.isRenderable());

		// Get concurrency level from user config
		const concurrency = this.userConfig.getConcurrency();

		// Process the templates in chunks to limit concurrency
		// This replaces the functionality of p-map's concurrency option
		for (let i = 0; i < filteredMap.length; i += concurrency) {
			// Create a chunk of tasks that will run in parallel
			const chunk = filteredMap.slice(i, i + concurrency);

			// Run the chunk of tasks in parallel
			await Promise.all(
				chunk.map(async (map) => {
					if (!map._pages) {
						throw new Error(`Internal error: _pages not found for ${map.inputPath}`);
					}

					// IMPORTANT: this is where template content is rendered
					try {
						for (let pageEntry of map._pages) {
							pageEntry.templateContent =
								await pageEntry.template.renderPageEntryWithoutLayout(pageEntry);
						}
					} catch (e) {
						if (ErrorUtil.isPrematureTemplateContentError(e)) {
							// Add to list of templates that need to be processed again
							usedTemplateContentTooEarlySet.add(map);

							// Reset cached render promise
							for (let pageEntry of map._pages) {
								pageEntry.template.resetCaches({ render: true });
							}
						} else {
							throw e;
						}
					}
				}),
			);
		}

		// Process templates that had premature template content errors
		// This is the second pass for templates that couldn't be rendered in the first pass
		// Retry in template order, not failure order (which varies with concurrency)
		let usedTemplateContentTooEarlyMap = filteredMap.filter((map) =>
			usedTemplateContentTooEarlySet.has(map),
		);
		for (let map of usedTemplateContentTooEarlyMap) {
			try {
				for (let pageEntry of map._pages) {
					pageEntry.templateContent =
						await pageEntry.template.renderPageEntryWithoutLayout(pageEntry);
				}
			} catch (e) {
				if (ErrorUtil.isPrematureTemplateContentError(e)) {
					// If we still have template content errors after the second pass,
					// it's likely a circular reference
					throw new UsingCircularTemplateContentReferenceError(
						`${map.inputPath} contains a circular reference (using collections) to its own templateContent.`,
					);
				} else {
					// rethrow?
					throw e;
				}
			}
		}
	}

	getTaggedCollection(tag) {
		let result;
		if (!tag || tag === "all") {
			result = this.collection.getAllSorted();
		} else {
			result = this.collection.getFilteredByTag(tag);
		}

		// May not return an array (can be anything)
		// https://www.11ty.dev/docs/collections-api/#return-values
		debug(`Collection: collections.${tag || "all"} size: ${result?.length}`);

		return result;
	}

	/* 3.0.0-alpha.1: setUserConfigCollections method removed (was only used for testing) */
	isUserConfigCollectionName(name) {
		let collections = this.userConfig.getCollections();
		return name && !!collections[name];
	}

	isDeferredUserConfigCollectionName(name) {
		return (
			this.isUserConfigCollectionName(name) &&
			!!this.userConfig.getCollectionOptions?.(name).defer &&
			!this.#ignoredDeferUserConfigCollectionNames.has(name)
		);
	}

	// Pagination needs the collection before its template is processed, so `defer` can’t apply
	#ignoreDeferForPaginatedCollections() {
		for (let entry of this.map) {
			let name = this.getPaginationTagTarget(entry);
			if (!this.isDeferredUserConfigCollectionName(name)) {
				continue;
			}

			this.#ignoredDeferUserConfigCollectionNames.add(name);
			this.logger?.warn(
				`Warning: \`defer: true\` was ignored for \`collections.${name}\` (via \`addCollection\`) because ${entry.inputPath} paginates over it.`,
			);
		}
	}

	getUserConfigCollectionNames() {
		return Object.keys(this.userConfig.getCollections());
	}

	// Records what a config collection reads so later additions can be checked against it (#4182)
	#getRecordingCollectionApi(reads) {
		return new Proxy(this.collection, {
			get(target, prop) {
				let value = Reflect.get(target, prop);
				if (typeof value !== "function") {
					reads.all = true;
					return value;
				}

				return (...args) => {
					if (prop === "getFilteredByTag" && args[0]) {
						reads.tags.push([args[0]]);
					} else if (prop === "getFilteredByTags" && args.length > 0) {
						reads.tags.push(args);
					} else if (prop === "getFilteredByGlob") {
						reads.globs.push(target.getGlobs(args[0]));
					} else if (prop !== "getGlobs") {
						reads.all = true;
					}
					return value.apply(target, args);
				};
			},
		});
	}

	#isReadByUserConfigCollection(reads, page) {
		if (reads.all) {
			return true;
		}

		let tags = TemplateData.getIncludedTagNames(page.data, this.config.keys.tags);
		if (reads.tags.some((tagSet) => tagSet.every((tag) => tags.includes(tag)))) {
			return true;
		}

		return reads.globs.some((globs) => isGlobMatch(page.inputPath, globs));
	}

	// Templates that paginate over a collection can’t be in it, so they don’t make it stale
	#checkForStaleUserConfigCollections(map, page) {
		let paginationTarget = this.getPaginationTagTarget(map);
		if (paginationTarget === SPECIAL_COLLECTION_NAMES.keys || paginationTarget === "all") {
			return;
		}

		for (let [name, reads] of this.#userConfigCollectionReads) {
			if (
				name === paginationTarget ||
				this.#staleUserConfigCollectionNames.has(name) ||
				!this.#isReadByUserConfigCollection(reads, page)
			) {
				continue;
			}

			this.#staleUserConfigCollectionNames.add(name);

			let advice = this.isDeferredUserConfigCollectionName(name)
				? "This is likely a circular reference via `eleventyImport` of `collections`."
				: `Use \`addCollection("${name}", callback, { defer: true })\` to run it after templates are added.`;

			this.logger?.warn(
				`Warning: \`collections.${name}\` (via \`addCollection\`) ran before ${map.inputPath} was added to collections, so it may be incomplete (e.g. via a circular \`eleventyImport\`). ${advice}`,
			);
		}
	}

	async getUserConfigCollection(name) {
		let configCollections = this.userConfig.getCollections();

		let reads = { all: false, tags: [], globs: [] };
		this.#userConfigCollectionReads.set(name, reads);

		// This works with async now
		let result = await configCollections[name](this.#getRecordingCollectionApi(reads));

		// May not return an array (can be anything)
		// https://www.11ty.dev/docs/collections-api/#return-values
		debug(`Collection: collections.${name} size: ${result?.length}`);
		return result;
	}

	populateCollectionsWithContent() {
		if (this.#collectionsDisabled) {
			return;
		}

		for (let collectionName in this.collectionsData) {
			// skip custom collections set in configuration files that have arbitrary types
			if (!Array.isArray(this.collectionsData[collectionName])) {
				continue;
			}

			for (let item of this.collectionsData[collectionName]) {
				// skip custom collections set in configuration files that have arbitrary types
				if (!isPlainObject(item) || !("inputPath" in item)) {
					continue;
				}

				let entry = this.getMapEntryForInputPath(item.inputPath);
				// This check skips precompiled collections
				if (entry) {
					let index = item.pageNumber || 0;
					let page = entry._pages[index];
					let content = Template.getRenderedContent(page);
					if (content !== undefined) {
						item.templateContent = content;
						// Copies of page entries (e.g. spread in a collection callback) and entries from another map need the pipeline copied
						if (item !== page) {
							item.contentPipeline = page.contentPipeline;
						}
					}
				}
			}
		}
	}

	async resolveRemainingComputedData() {
		let promises = [];
		for (let entry of this.map) {
			for (let pageEntry of entry._pages) {
				let computedData = ResolveConfigurationData.getValue(
					pageEntry.data,
					this.config.keys.computed,
				);
				if (computedData !== undefined) {
					promises.push(pageEntry.template.resolveRemainingComputedData(pageEntry.data));
				}
			}
		}
		return Promise.all(promises);
	}

	async generateLayoutsMap() {
		let layouts = {};

		for (let entry of this.map) {
			for (let page of entry._pages) {
				let tmpl = page.template;
				if (tmpl.templateUsesLayouts(page.data)) {
					let layoutKey = page.data[this.config.keys.layout];
					let layout = tmpl.getLayout(layoutKey);
					let layoutChain = await layout.getLayoutChain();
					let priors = [];
					for (let filepath of layoutChain) {
						if (!layouts[filepath]) {
							layouts[filepath] = new Set();
						}
						layouts[filepath].add(page.inputPath);
						for (let prior of priors) {
							layouts[filepath].add(prior);
						}
						priors.push(filepath);
					}
				}
			}
		}

		for (let key in layouts) {
			layouts[key] = Array.from(layouts[key]);
		}

		return layouts;
	}

	#onEachPage(callback) {
		for (let template of this.map) {
			for (let page of template._pages) {
				callback(page, template);
			}
		}
	}

	checkForDuplicatePermalinks() {
		let inputs = {};
		let outputPaths = {};
		let warnings = {};
		// Outputs that differ only by case overwrite each other on macOS and Windows
		let toKey = this.userConfig?.checkErrorReporting("caseCollisions", "allow")
			? (path) => path
			: (path) => path.toLowerCase();
		this.#onEachPage((page, template) => {
			if (page.outputPath === false || page.url === false) {
				// do nothing (also serverless)
			} else {
				// Make sure output doesn’t overwrite input (e.g. --input=. --output=.)
				// Related to https://github.com/11ty/eleventy/issues/3327
				if (toKey(page.outputPath) === toKey(page.inputPath)) {
					throw new DuplicatePermalinkOutputError(
						`The template at "${page.inputPath}" attempted to overwrite itself.`,
					);
				}

				let outputKey = toKey(page.outputPath);
				if (inputs[outputKey]) {
					throw new DuplicatePermalinkOutputError(
						`The template at "${page.inputPath}" attempted to overwrite an existing template at "${page.outputPath}".`,
					);
				}
				inputs[toKey(page.inputPath)] = true;

				let entry = {
					inputPath: template.inputPath,
					outputPath: page.outputPath,
					pageNumber: page.pageNumber,
				};
				if (!outputPaths[outputKey]) {
					outputPaths[outputKey] = [entry];
				} else {
					let entries = [entry, ...outputPaths[outputKey]];
					let differsByCase = entries.some((e) => e.outputPath !== page.outputPath);
					let list = entries
						.map(({ inputPath, outputPath, pageNumber }, index) => {
							let pageLabel =
								typeof pageNumber === "number" ? ` (pagination.pageNumber: ${pageNumber})` : "";
							let outputLabel = differsByCase ? ` → ${outputPath}` : "";
							return `  ${index + 1}. ${inputPath}${pageLabel}${outputLabel}\n`;
						})
						.join("");

					if (entries.every((e) => e.inputPath === template.inputPath)) {
						// A template can only conflict with itself via pagination, Issue #1946
						warnings[outputKey] =
							`Output conflict: multiple pages from pagination template \`${template.inputPath}\` are writing to \`${page.outputPath}\`. Often this means you used an unknown property which resolved to an empty string "" in your permalink.\n${list}`;
					} else {
						warnings[outputKey] =
							`Output conflict: multiple input files are writing to \`${page.outputPath}\`. Use distinct \`permalink\` values to resolve this conflict.\n${list}`;
					}
					outputPaths[outputKey].push(entry);
				}
			}
		});

		let warningList = Object.values(warnings);
		if (warningList.length) {
			// throw one at a time
			throw new DuplicatePermalinkOutputError(warningList[0]);
		}
	}

	checkForMissingFileExtensions() {
		// disabled in config
		if (this.userConfig?.checkErrorReporting("missingExtensions", "allow")) {
			return;
		}

		this.#onEachPage((page) => {
			if (
				page.outputPath === false ||
				page.url === false ||
				page.data.eleventyAllowMissingExtension ||
				EXTENSIONLESS_URL_ALLOWLIST.some((url) => page.url.endsWith(url))
			) {
				// do nothing (also serverless)
			} else {
				if (TemplatePath.getExtension(page.outputPath) === "") {
					let e =
						new Error(`The template at '${page.inputPath}' attempted to write to '${page.outputPath}'${page.data.permalink ? ` (via \`permalink\` value: '${page.data.permalink}')` : ""}, which is a target on the file system that does not include a file extension.

You *probably* want to add a file extension to your permalink so that hosts will know how to correctly serve this file to web browsers. Without a file extension, this file may not be reliably deployed without additional hosting configuration (it won’t have a mime type) and may also cause local development issues if you later attempt to write to a subdirectory of the same name.

Learn more: https://v3.11ty.dev/docs/permalinks/#trailing-slashes

This is usually but not *always* an error so if you’d like to disable this error message, add \`eleventyAllowMissingExtension: true\` somewhere in the data cascade for this template or use \`$config.configureErrorReporting({ missingExtensions: "allow" });\` to disable this feature globally.`);
					e.skipOriginalStack = true;
					throw e;
				}
			}
		});
	}

	// TODO move these into TemplateMapTest.js
	_testGetAllTags() {
		let allTags = {};
		for (let map of this.map) {
			let tags = map.data[this.config.keys.tags];
			if (Array.isArray(tags)) {
				for (let tag of tags) {
					allTags[tag] = true;
				}
			}
		}
		return Object.keys(allTags);
	}

	async _testGetUserConfigCollectionsData() {
		let collections = {};
		let configCollections = this.userConfig.getCollections();

		for (let name in configCollections) {
			collections[name] = configCollections[name](this.collection);

			debug(`Collection: collections.${name} size: ${collections[name].length}`);
		}

		return collections;
	}

	async _testGetTaggedCollectionsData() {
		let collections = {};
		collections.all = this.collection.getAllSorted();
		debug(`Collection: collections.all size: ${collections.all.length}`);

		let tags = this._testGetAllTags();
		for (let tag of tags) {
			collections[tag] = this.collection.getFilteredByTag(tag);
			debug(`Collection: collections.${tag} size: ${collections[tag].length}`);
		}
		return collections;
	}

	async _testGetAllCollectionsData() {
		let collections = {};
		let taggedCollections = await this._testGetTaggedCollectionsData();
		Object.assign(collections, taggedCollections);

		let userConfigCollections = await this._testGetUserConfigCollectionsData();
		Object.assign(collections, userConfigCollections);

		return collections;
	}

	async _testGetCollectionsData() {
		if (!this.cached) {
			await this.cache();
		}

		return this.collectionsData;
	}
}

export default TemplateMap;
