import { Merge, TemplatePath } from "@11ty/eleventy-utils";

import TemplateLayoutPathResolver from "./TemplateLayoutPathResolver.js";
import TemplateContent from "./TemplateContent.js";
import { getLayoutCache } from "./LayoutCache.js";
import { DataCascade } from "./Data/DataCascade.js";
import { DataMap, wrapContentLocation } from "./Data/DataSourceLocation.js";
import { applySidecar } from "./Data/Editable.js";
import TemplateData from "./Data/TemplateData.js";

// https://github.com/11ty/eleventy/issues/3954
class CdataWrapper {
	static PREFIX = "<![CDATA[STARTRAW";
	static POSTFIX = "ENDRAW]]>";

	constructor(pageTemplateSyntax = "", layoutTemplateSyntax = "") {
		this.isEligible = CdataWrapper.isEligible(pageTemplateSyntax, layoutTemplateSyntax);
	}

	// Markdown in Markdown layout only
	static isEligible(templateSyntax, layoutTemplateSyntax) {
		return (
			templateSyntax.split(",").includes("md") && layoutTemplateSyntax.split(",").includes("md")
		);
	}

	wrap(content) {
		if (this.isEligible) {
			return CdataWrapper.PREFIX + content + CdataWrapper.POSTFIX;
		}
		return content;
	}

	unwrap(content) {
		if (this.isEligible) {
			return content.replaceAll(CdataWrapper.PREFIX, "").replaceAll(CdataWrapper.POSTFIX, "");
		}

		return content;
	}
}

class TemplateLayout extends TemplateContent {
	#dataCache;
	#layoutDataCascade = new DataCascade();

	constructor(key, extensionMap, eleventyConfig) {
		if (!eleventyConfig || eleventyConfig.constructor.name !== "TemplateConfig") {
			throw new Error("Expected `eleventyConfig` in TemplateLayout constructor.");
		}

		let resolver = new TemplateLayoutPathResolver(key, extensionMap, eleventyConfig);
		let resolvedPath = resolver.getFullPath();

		super(resolvedPath, eleventyConfig);

		if (!extensionMap) {
			throw new Error("Expected `extensionMap` in TemplateLayout constructor.");
		}

		this.extensionMap = extensionMap;
		this.key = resolver.getNormalizedLayoutKey();
		this.dataKeyLayoutPath = key;
		this.inputPath = resolvedPath;
	}

	getLayoutDataCascade() {
		return this.#layoutDataCascade;
	}

	getKey() {
		return this.key;
	}

	getFullKey() {
		return TemplateLayout.resolveFullKey(this.dataKeyLayoutPath, this.inputDir);
	}

	getCacheKeys() {
		return new Set([this.dataKeyLayoutPath, this.getFullKey(), this.key]);
	}

	static resolveFullKey(key, inputDir) {
		return TemplatePath.join(inputDir, key);
	}

	static getTemplate(key, eleventyConfig, extensionMap) {
		let config = eleventyConfig.getConfig();
		if (!config.useTemplateCache) {
			return new TemplateLayout(key, extensionMap, eleventyConfig);
		}

		let inputDir = eleventyConfig.directories.input;
		let fullKey = TemplateLayout.resolveFullKey(key, inputDir);
		let layoutCache = getLayoutCache(eleventyConfig);
		if (!layoutCache.has(fullKey)) {
			let layout = new TemplateLayout(key, extensionMap, eleventyConfig);

			layoutCache.add(layout);

			return layout;
		}

		return layoutCache.get(fullKey);
	}

	async getTemplateLayoutMapEntry() {
		let { data: frontMatterData } = await this.getFrontMatterData();
		let sidecar = TemplateData.createSidecars(
			this.eleventyConfig,
			() => this.extensionMap,
		).getForLayout(this.inputPath);
		return {
			// Used by `TemplateLayout.getTemplate()`
			key: this.dataKeyLayoutPath,

			inputPath: this.inputPath,

			// used by `this.getData()`
			frontMatterData: sidecar ? applySidecar(frontMatterData, sidecar.data) : frontMatterData,
			ownFrontMatterData: frontMatterData,
			sidecar,
		};
	}

	async #getTemplateLayoutMap() {
		// For both the eleventy.layouts event and cyclical layout chain checking  (e.g., a => b => c => a)
		let layoutChain = new Set();
		layoutChain.add(this.inputPath);

		let cfgKey = this.config.keys.layout;
		let map = [];
		let mapEntry = await this.getTemplateLayoutMapEntry();

		map.push(mapEntry);

		while (mapEntry.frontMatterData && cfgKey in mapEntry.frontMatterData) {
			// Layout of the current layout
			let parentLayoutKey = mapEntry.frontMatterData[cfgKey];

			let layout = TemplateLayout.getTemplate(
				parentLayoutKey,
				this.eleventyConfig,
				this.extensionMap,
			);

			// Abort if a circular layout chain is detected. Otherwise, we'll time out and run out of memory.
			if (layoutChain.has(layout.inputPath)) {
				throw new Error(
					`Your layouts have a circular reference, starting at ${map[0].key}! The layout at ${layout.inputPath} was specified twice in this layout chain.`,
				);
			}

			// Keep track of this layout so we can detect duplicates in subsequent iterations
			layoutChain.add(layout.inputPath);

			// reassign for next loop
			mapEntry = await layout.getTemplateLayoutMapEntry();

			map.push(mapEntry);
		}

		this.layoutChain = Array.from(layoutChain);

		return map;
	}

	async getTemplateLayoutMap() {
		if (!this.cachedLayoutMap) {
			this.cachedLayoutMap = this.#getTemplateLayoutMap();
		}

		return this.cachedLayoutMap;
	}

	async getLayoutChain() {
		if (!Array.isArray(this.layoutChain)) {
			await this.getTemplateLayoutMap();
		}

		return this.layoutChain;
	}

	async #getData() {
		let map = await this.getTemplateLayoutMap();
		let dataToMerge = [];
		for (let j = map.length - 1; j >= 0; j--) {
			let { frontMatterData, ownFrontMatterData, inputPath, sidecar } = map[j];
			dataToMerge.push(frontMatterData);
			// Shared by every page using the layout
			this.#layoutDataCascade.mergeTopLevel(
				ownFrontMatterData,
				inputPath,
				{ shared: true },
				sidecar,
			);
		}

		// Deep merge of layout front matter
		let data = Merge({}, ...dataToMerge);
		delete data[this.config.keys.layout];

		// A layout’s `templateEngineOverride` applies only to that layout, not the page, Issue #445
		delete data[this.config.keys.engineOverride];
		delete data[`override:${this.config.keys.engineOverride}`];

		return data;
	}

	async getData() {
		if (!this.#dataCache) {
			this.#dataCache = this.#getData();
		}

		return this.#dataCache;
	}

	async #getCachedCompiledLayoutFunction() {
		let rawInput = await this.getPreRender();
		let { data } = await this.getFrontMatterData();
		return this.compile(rawInput, { engineOverride: this.getEngineOverride(data) });
	}

	// Do only cache this layout’s render function and delegate the rest to the other templates.
	async getCachedCompiledLayoutFunction() {
		if (!this.cachedCompiledLayoutFunction) {
			this.cachedCompiledLayoutFunction = this.#getCachedCompiledLayoutFunction();
		}

		return this.cachedCompiledLayoutFunction;
	}

	async getCompiledLayoutFunctions() {
		let layoutMap = await this.getTemplateLayoutMap();
		let fns = [];

		try {
			fns.push({
				inputPath: this.inputPath,
				template: this,
				render: await this.getCachedCompiledLayoutFunction(),
			});

			if (layoutMap.length > 1) {
				let [, /*currentLayout*/ parentLayout] = layoutMap;
				let { key } = parentLayout;

				let layoutTemplate = TemplateLayout.getTemplate(
					key,
					this.eleventyConfig,
					this.extensionMap,
				);

				// The parent already includes the rest of the layout chain
				let upstreamFns = await layoutTemplate.getCompiledLayoutFunctions();
				for (let j = 0, k = upstreamFns.length; j < k; j++) {
					fns.push(upstreamFns[j]);
				}
			}

			return fns;
		} catch (e) {
			getLayoutCache(this.eleventyConfig).clear();
			throw e;
		}
	}

	async render() {
		throw new Error("Internal error: `render` was removed from TemplateLayout.js in Eleventy 3.0.");
	}

	// Inefficient? We want to compile all the templatelayouts into a single reusable callback?
	// Trouble: layouts may need data variables present downstream/upstream
	// This is called from Template->renderPageEntry
	async renderLayoutPageEntry(pageEntry, dataCascade) {
		let pageTemplateSyntax = pageEntry.template?.getEngineNames(
			pageEntry.template.getEngineOverride(pageEntry.data),
		);
		let templateContent = dataCascade
			? pageEntry.template.getDataMapContent(pageEntry.data)
			: pageEntry.templateContent;
		let compiledFunctions = await this.getCompiledLayoutFunctions();
		// `content` points to the file that rendered it (the page template or the child layout)
		let contentFilePath = pageEntry.template?.inputPath;

		for (let { render, template } of compiledFunctions) {
			await template.asyncTemplateInitialization();

			let { data: layoutFrontMatterData } = await template.getFrontMatterData();
			let layoutTemplateSyntax = template.getEngineNames(
				template.getEngineOverride(layoutFrontMatterData),
			);
			let cdata = new CdataWrapper(pageTemplateSyntax, layoutTemplateSyntax);

			try {
				let data = {
					...pageEntry.data,
					// This should come *after* data, so `content` have override `content` props set in data cascade
					content: cdata.wrap(
						dataCascade ? wrapContentLocation(contentFilePath, templateContent) : templateContent,
					),
				};
				templateContent = cdata.unwrap(
					await render(dataCascade ? DataMap.create(data, dataCascade.getLocations()) : data),
				);
				contentFilePath = template.inputPath;
			} catch (e) {
				await template.offsetBodyErrorLineNumbers(e, await template.getPreRender());
				throw e;
			}
		}

		// Don’t set `templateContent` on pageEntry because collection items should not have layout markup
		return templateContent;
	}

	resetCaches(types) {
		super.resetCaches(types);
		this.#dataCache = undefined;
		this.#layoutDataCascade = new DataCascade();
		delete this.layoutChain;
		delete this.cachedLayoutMap;
		delete this.cachedCompiledLayoutFunction;
	}
}

export default TemplateLayout;
