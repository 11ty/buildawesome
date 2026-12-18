import { parse } from "node:path";

import ErrorUtil from "../Errors/ErrorUtil.js";
import { snapshotPageBundles } from "../Util/PageBundles.js";
import {
	DATA_MAP_EVENT,
	DataMap,
	finalizeDataMap,
	stashAttributeMarkers,
	wantsDataMaps,
} from "./DataSourceLocation.js";

// A data map that couldn’t be rendered, and why
class DataMapFailure {
	constructor(error) {
		this.error = error;
	}
}

// An error and the errors that caused it, the one first thrown last
function getErrorChain(error) {
	let chain = [];
	for (let e = error; e instanceof Error && !chain.includes(e); e = e.cause) {
		chain.push(e);
	}
	return chain;
}

// Where an error was thrown: the first stack frame in the template’s file, else where the first of its causes was thrown
function getErrorFrame(error, inputPath) {
	let frames = getErrorChain(error)
		.reverse()
		.flatMap((e) =>
			String(e.stack || "")
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => line.startsWith("at ")),
		);
	let file = parse(inputPath).base;
	return frames.find((frame) => frame.includes(file)) ?? frames[0];
}

// Only HTML output, while something listens for data maps
export function wantsDataMapContent(template, data) {
	return Boolean(
		template.dataCascade &&
		(data.page?.outputPath || "").endsWith(".html") &&
		wantsDataMaps(template.config),
	);
}

// A page’s body rendered with its values marked, or the error it threw: thrown where it’s read, which logs it
export async function renderDataMapContent(template, fn, data) {
	let { dataCascade, templateData } = template;
	dataCascade.mergeWithUpstreamDataCascade(
		template.getLayoutDataCascade(),
		templateData.getGlobalDataCascade(),
	);
	dataCascade.assignFromUpstreamDataCascade(templateData.getCollectionsDataCascade());
	// Code it adds to bundles is marked, and would be output by the page
	let restoreBundles = snapshotPageBundles(template.eleventyConfig, data.page?.url);
	try {
		return await fn(DataMap.create(data, dataCascade.getLocations()));
	} catch (e) {
		return e;
	} finally {
		restoreBundles();
	}
}

// `getTransformCache(content)` gives the watch build’s cached transform output for this content, if any
async function render(template, pageEntry, getTransformCache) {
	if (!(pageEntry?.outputPath || "").endsWith(".html")) {
		return;
	}

	let content;
	let layoutKey = pageEntry.data[template.config.keys.layout];
	if (template.engine.useLayouts() && layoutKey) {
		let layout = template.getLayout(layoutKey);
		content = await layout.renderLayoutPageEntry(pageEntry, template.dataCascade);
	} else {
		content = template.getDataMapContent(pageEntry.data);
	}

	// Not the code this render’s layouts added (marked), nor what the page’s transforms did: a cached page ran none
	template.resetToPageBundles();

	content = stashAttributeMarkers(content);
	let cache = getTransformCache(content);
	let cached = cache?.instance.getDataMap(pageEntry.outputPath, cache.hash);
	if (cached) {
		content = cached.content;
	} else {
		content = await template.runTransforms(content, pageEntry);
		cache?.instance.setDataMap(pageEntry.outputPath, cache.hash, content);
	}

	// Not cached: its source values are recorded again in each render
	return finalizeDataMap(content);
}

// A page’s data map, or a `DataMapFailure`: a development aid, so it never fails the build
export async function renderDataMap(template, pageEntry, getTransformCache) {
	let restoreBundles = snapshotPageBundles(template.eleventyConfig, pageEntry.url);
	try {
		return await render(template, pageEntry, getTransformCache);
	} catch (e) {
		// What went wrong, and what first caused it where that was something else (a transform’s own error, say)
		let messages = getErrorChain(e).map(({ message }) => ErrorUtil.cleanMessage(message));
		let error = [...new Set([messages[0], messages.at(-1)])].filter(Boolean).join(" Caused by: ");
		let frame = getErrorFrame(e, pageEntry.inputPath);
		// Only rendered while editing, so never noise: shown under `--quiet` too
		template.logger.forceWarn(
			`Warning: could not render the data map for ${pageEntry.url} (${pageEntry.inputPath} to ${pageEntry.outputPath}): ${error}${frame ? `\n    ${frame}` : ""}`,
		);
		// Still sent to the dev server, which drops the page’s previous map and says why
		return new DataMapFailure(error);
	} finally {
		restoreBundles();
	}
}

// Held in memory by the dev server, never written to the output folder. `null` with the `error` it failed with
export function emitDataMap(events, page, dataMap) {
	let failed = dataMap instanceof DataMapFailure;
	return events.emit(DATA_MAP_EVENT, {
		url: page.url,
		inputPath: page.inputPath,
		outputPath: page.outputPath,
		content: failed ? null : dataMap,
		...(failed ? { error: dataMap.error } : {}),
	});
}
