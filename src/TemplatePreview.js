import TemplateRender from "./TemplateRender.js";
import { snapshotPageBundles } from "./Util/PageBundles.js";

/* A body as its page renders it, with its data and transforms but no layout, for the editor’s preview. Its own
 * TemplateRender, so the page’s engine override and compile cache are left alone, and the page’s bundles as they were
 */
export async function renderPreview(template, pageEntry, str, { engineOverride } = {}) {
	let { data } = pageEntry;
	let tr = new TemplateRender(template.inputPath, template.eleventyConfig);
	tr.extensionMap = template.extensionMap;
	await tr.init();
	let override = engineOverride ?? template.getEngineOverride(data);
	if (override !== undefined) {
		await tr.setEngineOverride(override);
	}

	let restoreBundles = snapshotPageBundles(template.eleventyConfig, data.page?.url);
	try {
		let fn = await tr.getCompiledTemplate(str);
		let html = await fn(data);
		return await template.runTransforms(html, pageEntry);
	} finally {
		restoreBundles();
	}
}
