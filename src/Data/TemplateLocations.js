import lodash from "@11ty/lodash-custom";
import { DeepCopy, TemplatePath } from "@11ty/eleventy-utils";

import { DataCascade } from "./DataCascade.js";
import {
	EDITABLE_KEY,
	findEditableEntry,
	normalizeEditable,
	withoutSidecarValues,
} from "./Editable.js";
import {
	deferLocationsToFile,
	getWritableLocations,
	setCascadeBase,
} from "./DataSourceLocation.js";
import { ResolveConfigurationData } from "./ResolveConfigurationData.js";

const { get: lodashGet } = lodash;

// Locates a template’s own data: its front matter, a `.11ty.js` `data` export, and `addTemplate` data, each patched by its sidecar
export function mergeFrontMatterLocations(
	dataCascade,
	inputPath,
	{ frontMatterData, extraData, virtualTemplateData, sidecar },
) {
	if (!dataCascade) {
		return;
	}
	// A virtual template’s sidecar patches its data as `addTemplate` set it, after its front matter
	let sidecarOverVirtual = sidecar && virtualTemplateData;

	// Editable whatever its language (`---js` too): the sidecar patches what it evaluates to
	dataCascade.mergeTopLevel(
		frontMatterData,
		inputPath,
		{},
		sidecarOverVirtual ? undefined : sidecar,
	);

	if (extraData) {
		// Its file is known, but can’t be written
		dataCascade.mergeTopLevel(
			sidecar && !sidecarOverVirtual ? withoutSidecarValues(extraData, sidecar.data) : extraData,
			inputPath,
			{ readonly: true },
		);
	}

	// Set in JavaScript, but credited to the virtual template’s path and edited through its sidecar, whose values win
	if (sidecarOverVirtual) {
		dataCascade.mergeTopLevel(virtualTemplateData, inputPath, {}, sidecar);
	} else if (virtualTemplateData) {
		dataCascade.mergeTopLevel(virtualTemplateData, inputPath);
	}
}

// Locates `page.*`, and each computed value at the file-backed value it is edited as
export function mergeTemplateLocations(template, data, warnOnce) {
	if (!template.dataCascade) {
		return;
	}

	// Set page.* as read only
	template.dataCascade.mergeToLocation(
		data.page,
		"page",
		DataCascade.ELEVENTY_SUPPLIED_PATH,
		"page",
	);

	// `page.date` defers to the `date` it came from, and is named for it
	if (template.dataCascade.getLocation("date")) {
		template.dataCascade.setLocation("page.date", template.dataCascade.getLocation("date"));
		template.dataCascade.setCascadePath("page.date", "date", true);
	}

	// `page.url` and `page.outputPath` are named for the `permalink` they came from
	let permalinkSelector;
	if (data?.eleventyComputed?.permalink !== undefined) {
		permalinkSelector = "eleventyComputed.permalink";
	} else if (data?.permalink !== undefined) {
		permalinkSelector = "permalink";
	}

	if (permalinkSelector) {
		let permalink = ResolveConfigurationData.getValue(data, permalinkSelector);
		// Only a string permalink can be edited in place
		let readonly = typeof permalink !== "string";

		for (let key of ["url", "outputPath"]) {
			template.dataCascade.mergeToLocation(
				data.page[key],
				`page.${key}`,
				template.inputPath,
				permalinkSelector,
			);
			template.dataCascade.setCascadePath(`page.${key}`, permalinkSelector, readonly);
		}
	}

	if (template.computedData?.computedKeys) {
		let keys = Array.from(template.computedData?.computedKeys).filter(
			(selector) => !["page.url", "page.outputPath"].includes(selector),
		);
		// Resolved before any is marked, which would overwrite the locations they read (e.g. its own `title`)
		let sources = new Map(
			keys.map((key) => [key, getComputedSource(template, key, data, new Set(keys), warnOnce)]),
		);
		for (let key of keys) {
			let source = sources.get(key) ?? getComputedSidecarLocation(template, key, data);
			if (source) {
				template.dataCascade.setLocation(key, source);
			} else {
				template.dataCascade.markLocationAsComputed(key);
			}
		}
	}
}

/* A computed value `$editable` lists, which reads its own name (so a value set for it wins) and which no file but
 * the page’s sidecar sets: edited as the sidecar’s, where its edits go
 */
function getComputedSidecarLocation(template, key, data) {
	let templateData = template.templateData;
	if (!templateData?.sidecars.isEnabled() || ["permalink", "date"].includes(key)) {
		return;
	}
	let entry = findEditableEntry(normalizeEditable(data?.[EDITABLE_KEY]), key);
	if (!entry?.exact || !template.computedData.getReads(key, data).includes(key)) {
		return;
	}
	let sidecar = TemplatePath.stripLeadingDotSlash(
		templateData.sidecars.getTemplatePath(template.inputPath),
	);
	let files = getWritableLocations(template.dataCascade.getLocation(key), key).map(({ location }) =>
		TemplatePath.stripLeadingDotSlash(location.filePath),
	);
	if (files.some((file) => file !== sidecar)) {
		return;
	}
	let value = lodashGet(data, key);
	if (value === undefined || typeof value === "function") {
		return;
	}
	return DataCascade.getMappingObject(value, sidecar, key);
}

/* The file-backed value a computed value is edited as (like a filter’s result): the one `$editable` names as its
 * `source`, else the one named like it, else the only one it reads. Another computed key it reads counts as that
 * key’s source
 */
function getComputedSource(template, key, data, computedKeys, warnOnce, stack = []) {
	// Edited by their own rules
	if (["permalink", "date"].includes(key) || stack.includes(key)) {
		return;
	}
	// Objects and arrays aren’t edited as one value
	let value = lodashGet(data, key);
	if (!["string", "number", "boolean"].includes(typeof value)) {
		return;
	}
	// Only the deepest paths read: `page.url`, not the `page` read on the way to it
	let reads = template.computedData.getReads(key, data);
	reads = reads.filter((path) => !reads.some((other) => other.startsWith(`${path}.`)));
	let getNodes = (path) =>
		path !== key && computedKeys.has(path)
			? [getComputedSource(template, path, data, computedKeys, warnOnce, [...stack, key])]
			: getWritableLocations(template.dataCascade.getLocation(path), path);

	// Named in `$editable` (`source`), where the page has it in a file: over the automatic choice
	let entry = findEditableEntry(normalizeEditable(data?.[EDITABLE_KEY]), key);
	let source = entry?.exact ? entry.options.source : undefined;
	if (typeof source === "string" && source) {
		if (!reads.some((path) => path === source || path.startsWith(`${source}.`))) {
			warnOnce(
				`editable-source:${template.inputPath}:${key}`,
				`Warning: \`${EDITABLE_KEY}.${key}.source\` names \`${source}\`, which the computed \`${key}\` doesn’t read (in ${template.inputPath})`,
			);
		}
		let nodes = getNodes(source);
		if (nodes.length === 1 && nodes[0]) {
			return nodes[0];
		}
	}

	let found = new Map();
	// A computed key it reads with no source of its own leaves it without a single one
	let unresolved = false;
	for (let path of reads) {
		for (let node of getNodes(path)) {
			if (node) {
				found.set(`${node.location.filePath}#${node.location.selectorLocation}`, node);
			} else {
				unresolved = true;
			}
		}
	}
	// Its own name is its home, e.g. a computed `title` reading `title` (and `draft`) is edited as `title`
	let own = Array.from(found.values()).find((node) => node.location.cascadePath === key);
	if (own) {
		return own;
	}
	// Otherwise the one value it reads, e.g. a `headline` built from `title`
	if (found.size === 1 && !unresolved) {
		return Array.from(found.values())[0];
	}
}

// Locates each collection entry’s values in the files its own template reads them from
export function mergeCollectionLocations(templateData, collectionsData) {
	let collectionsDataCascade = templateData?.getCollectionsDataCascade();
	if (!collectionsDataCascade) {
		return;
	}

	for (let [name, collection] of Object.entries(collectionsData)) {
		let index = 0;
		for (let entry of collection) {
			let entrySelector = `collections[${name}][${index}]`;
			let readOnlyEntry = {
				page: entry.page,
				rawInput: entry.rawInput,
				inputPath: entry.inputPath,
				date: entry.date,
				outputPath: entry.outputPath,
				url: entry.url,
			};

			collectionsDataCascade.mergeToLocation(
				readOnlyEntry,
				entrySelector,
				DataCascade.ELEVENTY_SUPPLIED_PATH,
				entrySelector,
			);

			// Rendered content is mapped as it renders, not as a single value
			collectionsDataCascade.mergeToLocation({ templateContent: "", content: "" }, entrySelector);
			// The entry’s own data cascade knows which file each key came from
			if (templateData.hasTemplateDirectoryDataCascade(entry.inputPath)) {
				let entryCascade = templateData.getTemplateDirectoryDataCascade(entry.inputPath);
				// Global data merges into the entry’s cascade when it renders, which is later than this
				let entryLocations = DeepCopy(
					{},
					templateData.getGlobalDataCascade()?.getLocations(),
					entryCascade.getLocations(),
				);
				delete entryLocations.collections;
				// `data.page.*` names the file it belongs to, like the entry’s own `page`
				entryLocations.page = deferLocationsToFile(entryLocations.page, entry.inputPath);
				// Values keep the names their own template gives them
				collectionsDataCascade.setLocation(`${entrySelector}.data`, setCascadeBase(entryLocations));

				// Entry fields are the entry’s own `page.*`, named as its template names them
				for (let key of Object.keys(readOnlyEntry)) {
					collectionsDataCascade.setLocation(
						`${entrySelector}.${key}`,
						deferLocationsToFile(
							entryCascade.getLocation(key === "page" ? "page" : `page.${key}`),
							entry.inputPath,
						),
					);
				}
			} else {
				let dataWithoutCollections = { ...entry.data };
				delete dataWithoutCollections.collections;
				collectionsDataCascade.mergeToLocation(
					dataWithoutCollections,
					`${entrySelector}.data`,
					entry.inputPath,
				);
			}

			index++;
		}
	}
}
