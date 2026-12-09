import { TemplatePath } from "@11ty/eleventy-utils";

import {
	EDITABLE_KEY,
	getDataFileSidecarPath,
	getEditablePath,
	getLockedKeys,
	getTemplateSidecarPath,
	normalizeEditable,
	resolveEditableChoices,
	validateEditableDefinition,
} from "./Editable.js";

/* Each page’s normalized `$editable`, its data files most specific first (whether they exist or not), and the
 * shared files it uses beyond them: layouts nearest first, then global JSON data, each with the sidecar its edits go to
 */
export async function generateEditableMap(orderedMap, { config, logger }) {
	let urlToEditable = {};
	let warned = new Set();
	let globalData;
	for (let entry of orderedMap) {
		let templateData = entry.template.templateData;
		let dataFiles = templateData ? await templateData.getLocalDataPaths(entry.inputPath) : [];
		dataFiles = dataFiles.map((path) => TemplatePath.stripLeadingDotSlash(path)).reverse();
		// Where this page’s edits go, whether it exists yet or not
		let sidecar = templateData?.sidecars.isEnabled()
			? TemplatePath.stripLeadingDotSlash(templateData.sidecars.getTemplatePath(entry.inputPath))
			: undefined;
		if (sidecar) {
			dataFiles.unshift(sidecar);
		}
		// The path in the data each global JSON file is read into (`_data/site/nav.json` is `site.nav`)
		if (sidecar && !globalData) {
			globalData = [...templateData.getGlobalDataFilesByKey().values()]
				.flat()
				.filter((file) => getDataFileSidecarPath(file))
				.map((file) => ({
					file: TemplatePath.stripLeadingDotSlash(file),
					sidecar: TemplatePath.stripLeadingDotSlash(getDataFileSidecarPath(file)),
					prefix: templateData.getObjectPathForDataFile(file),
				}));
		}

		// What the template’s front matter evaluated to (`---js` too), as its sidecar patches it: not after a
		// preprocessor or computed data changed it for rendering
		let frontMatter = sidecar ? (await entry.template.getFrontMatterData?.())?.data : undefined;

		for (let page of entry._pages) {
			let value = page.data?.[EDITABLE_KEY];
			for (let { message } of validateEditableDefinition(value)) {
				if (!warned.has(message)) {
					warned.add(message);
					logger?.warn(`${message} (via ${entry.inputPath})`);
				}
			}
			let layouts = [];
			let layoutKey = sidecar && page.data?.[config.keys.layout];
			if (layoutKey) {
				let chain = await entry.template.getLayout(layoutKey).getLayoutChain();
				layouts = chain.map((file) => ({
					file: TemplatePath.stripLeadingDotSlash(file),
					sidecar: TemplatePath.stripLeadingDotSlash(
						getTemplateSidecarPath(file, entry.template.extensionMap),
					),
				}));
			}
			// `choices` resolved against the page’s data, so a data path is `[{ id, label }]` from here on
			let editable = resolveEditableChoices(normalizeEditable(value), page.data);
			let lockedKeys = getLockedKeys(value).filter((key) => !Object.hasOwn(editable || {}, key));
			urlToEditable[page.url] = {
				inputPath: TemplatePath.stripLeadingDotSlash(entry.inputPath),
				// Added with `addTemplate`: no file of its own, only its sidecar
				virtual: Boolean(entry.template.isVirtualTemplate?.()),
				// What its own data lists (`addTemplate`’s, its front matter, its sidecar), not what it inherits
				ownEditable: normalizeEditable(frontMatter?.[EDITABLE_KEY]),
				editable,
				// Each `locked: true` key the page has, with its value (`null` for `content`, its body)
				locked: {
					...getEditableValues(
						page.data,
						Object.fromEntries(
							lockedKeys.filter((key) => key !== "content").map((key) => [key, {}]),
						),
					),
					...(lockedKeys.includes("content") ? { content: null } : {}),
				},
				// Each listed property in it, for front matter DataWriter can’t read
				values: getEditableValues(frontMatter, editable),
				/* Each as the page’s data has it, and the file it came from: for a data file DataWriter can’t read either
				 * (JavaScript), whose sidecar patches what it evaluates to
				 */
				dataValues: getEditableValues(page.data, editable),
				locations: getEditableLocations(
					[entry.template.dataCascade, templateData?.getGlobalDataCascade()],
					editable,
				),
				dataFiles,
				sidecar,
				layouts,
				globalData: globalData ?? [],
				pageNumber: page.pageNumber ?? 0,
				date: page.date,
				tags: page.data?.tags,
			};
		}
	}
	return { urlToEditable };
}

// The template’s own cascade first, then global data’s, which is merged into it only as it renders
function getEditableLocations(dataCascades, editable) {
	let locations = {};
	for (let key of Object.keys(editable || {})) {
		let filePath = dataCascades
			.map((dataCascade) => dataCascade?.getLocation(key)?.location?.filePath)
			.find(Boolean);
		if (typeof filePath === "string" && !filePath.startsWith("11ty")) {
			locations[key] = TemplatePath.stripLeadingDotSlash(filePath);
		}
	}
	return locations;
}

// JSON-safe (a date as its ISO string), and only what’s set: not a function, nor anything missing
function getEditableValues(data, editable) {
	let values = {};
	for (let key of Object.keys(editable || {})) {
		let value = getEditablePath(key).reduce((parent, name) => parent?.[name], data);
		if (value === undefined || typeof value === "function") {
			continue;
		}
		try {
			values[key] = JSON.parse(JSON.stringify(value));
		} catch (e) {
			// Not JSON (circular, say): left out
		}
	}
	return values;
}
