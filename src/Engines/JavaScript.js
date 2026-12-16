import { TemplatePath, isPlainObject } from "@11ty/eleventy-utils";

import TemplateEngine from "./TemplateEngine.js";
import BaseError from "../Errors/BaseError.js";
import getJavaScriptData from "../Util/GetJavaScriptData.js";
import { DynamicImport } from "../Util/Require.js";
import { isMarkup } from "../Util/Markup.js";
import { augmentFunction, augmentObject, bindFunctions } from "./Util/ContextAugmenter.js";
import { ArgumentHelper } from "../Data/DataSourceLocation.js";

// `fatal` throws on binary content, `ignoreBOM` (confusingly) preserves the byte order mark
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

class JavaScriptTemplateNotDefined extends BaseError {}

export default class JavaScript extends TemplateEngine {
	static RESERVED_FUNCTION_NAMES = ["render", "data"];

	// Instances made from a default export do not include the module’s other exports (e.g. `bundle`)
	#moduleExports = new WeakMap();

	constructor(name, templateConfig) {
		super(name, templateConfig);
		this.instances = {};

		this.addConfigEventListener("buildawesome#templatemodified", (inputPath, metadata = {}) => {
			let { usedByDependants, relevantLayouts } = metadata;
			// Remove from cached instances when modified
			let instancesToDelete = [
				inputPath,
				...(usedByDependants || []),
				...(relevantLayouts || []),
			].map((entry) => TemplatePath.addLeadingDotSlash(entry));
			for (let inputPath of instancesToDelete) {
				if (inputPath in this.instances) {
					delete this.instances[inputPath];
				}
			}
		});
	}

	get cacheable() {
		return false;
	}

	normalize(result) {
		if (typeof result?.then === "function") {
			return result.then((resolved) => this.normalize(resolved));
		}

		// Includes Buffer
		if (result instanceof Uint8Array) {
			try {
				return UTF8.decode(result);
			} catch {
				// Binary output (e.g. an image), issue #3629
				return result;
			}
		}

		return isMarkup(result) ? result.toString() : result;
	}

	// `server.js` (and its aliases) keep their own `this` where `11ty.js` adds data, filters, and shortcodes to it
	get #isServerTemplate() {
		return this.name === "server.js";
	}

	// String, Buffer, Promise
	// Function, Class
	// Object
	// Module
	_getInstance(mod) {
		let noop = function () {
			return "";
		};

		let originalModData = mod?.data;

		if (typeof mod === "object" && mod.default && this.eleventyConfig.getIsProjectUsingEsm()) {
			mod = mod.default;
		}

		if (typeof mod === "string" || mod instanceof Buffer || mod.then) {
			return { render: () => mod };
		} else if (typeof mod === "function") {
			if (mod.prototype?.data || mod.prototype?.render) {
				if (!("render" in mod.prototype)) {
					mod.prototype.render = noop;
				}

				if (!("data" in mod.prototype) && !mod.data && originalModData) {
					mod.prototype.data = originalModData;
				}

				return new mod();
			} else {
				// JavaScript lol
				if (mod.toString().trimStart().startsWith("class ")) {
					// we already know that mod.prototype.data and mod.prototype.render do not exist (per above)
					// now we look for instance properties for `data` or `render`, issue #1645
					let modInstance = new mod();
					if (Object.hasOwn(modInstance, "data") || Object.hasOwn(modInstance, "render")) {
						if (!Object.hasOwn(modInstance, "render")) {
							mod.prototype.render = noop;
						}

						if (!Object.hasOwn(modInstance, "data") && !mod.data && originalModData) {
							mod.prototype.data = originalModData;
						}

						return modInstance;
					} else {
						throw new Error(
							"Invalid class signature for an 11ty.js template: needs a render or data instance property.",
						);
					}
				}

				return {
					...(originalModData ? { data: originalModData } : undefined),
					// `this` is undefined in `.server.js` functions, not this wrapper object
					render: this.#isServerTemplate ? (...args) => mod(...args) : mod,
				};
			}
		} else if ("data" in mod || "render" in mod) {
			if (!mod.render) {
				mod.render = noop;
			}
			if (!mod.data && originalModData) {
				mod.data = originalModData;
			}
			return mod;
		}
	}

	async #getInstanceFromInputPath(inputPath) {
		let mod;
		let relativeInputPath =
			this.eleventyConfig.directories.getInputPathRelativeToInputDirectory(inputPath);
		let virtualTemplate = this.config.virtualTemplates[relativeInputPath];
		if (virtualTemplate) {
			mod = virtualTemplate.content;
		} else {
			let isEsm = this.eleventyConfig.getIsProjectUsingEsm();
			let cacheBust = !this.cacheable || !this.config.useTemplateCache;
			mod = await DynamicImport(inputPath, isEsm ? "esm" : "cjs", {
				cacheBust,
			});
		}

		let inst = this._getInstance(mod);
		if (inst) {
			this.instances[inputPath] = inst;
			// Copy when shared, as `11ty.js` render adds same-named shortcodes (e.g. `css`) to `inst`
			this.#moduleExports.set(inst, inst === mod ? { ...mod } : mod);
		} else {
			throw new JavaScriptTemplateNotDefined(
				`No JavaScript template returned from ${inputPath}. Did you assign module.exports (CommonJS) or export (ESM)?`,
			);
		}
		return inst;
	}

	async getInstanceFromInputPath(inputPath) {
		if (!this.instances[inputPath]) {
			this.instances[inputPath] = this.#getInstanceFromInputPath(inputPath);
		}

		return this.instances[inputPath];
	}

	/**
	 * JavaScript files defer to the module loader rather than read the files to strings
	 *
	 * @override
	 */
	needsToReadFileContents() {
		return false;
	}

	/**
	 * Use the module loader directly
	 *
	 * @override
	 */
	useJavaScriptImport() {
		return true;
	}

	async getExtraDataFromFile(inputPath) {
		let inst = await this.getInstanceFromInputPath(inputPath);
		return getJavaScriptData(inst, inputPath);
	}

	getJavaScriptFunctions(inst) {
		let fns = {};
		let configFns = this.config.javascript.functions;

		for (let key in configFns) {
			// `render` and `data` are reserved for the template’s own API, issue #2454
			if (JavaScript.RESERVED_FUNCTION_NAMES.includes(key)) {
				throw new Error(
					`A shortcode, filter, or JavaScript function named \`${key}\` conflicts with the reserved \`${key}\` property on 11ty.js templates. Rename it to use 11ty.js templates (e.g. Render plugin \`tagNameFile\` option).`,
				);
			}

			// prefer pre-existing `page` javascriptFunction, if one exists
			fns[key] = augmentFunction(ArgumentHelper.wrapFilter(configFns[key]), {
				source: inst,
				dataGetter: (inst) => inst.getData(),
				overwrite: false,
			});
		}
		return fns;
	}

	// Backwards compat
	static wrapJavaScriptFunction(inst, fn) {
		return augmentFunction(ArgumentHelper.wrapFilter(fn), {
			source: inst,
			dataGetter: (inst) => inst.getData(),
		});
	}

	addExportsToBundles(inst, url) {
		let cfg = this.eleventyConfig.userConfig;
		if (!("getBundleManagers" in cfg)) {
			return;
		}

		let managers = cfg.getBundleManagers();
		for (let name in managers) {
			let mgr = managers[name];
			let key = mgr.getBundleExportKey();
			if (!key) {
				continue;
			}

			let bundleExport = this.#moduleExports.get(inst)?.[key] ?? inst[key];

			if (typeof bundleExport === "string") {
				// export const css = ``;
				mgr.addToPage(url, bundleExport);
			} else if (isPlainObject(bundleExport)) {
				if (typeof bundleExport[name] === "string") {
					// Object with bundle names:
					// export const bundle = {
					//   css: ``
					// };
					mgr.addToPage(url, bundleExport[name]);
				} else if (isPlainObject(bundleExport[name])) {
					// Object with bucket names:
					// export const bundle = {
					//   css: {
					//     default: ``
					//   }
					// };
					for (let bucketName in bundleExport[name]) {
						mgr.addToPage(url, bundleExport[name][bucketName], bucketName);
					}
				}
			}
		}
	}

	#isVirtualTemplateContent(str, inputPath) {
		let relativeInputPath =
			this.eleventyConfig.directories.getInputPathRelativeToInputDirectory(inputPath);
		return this.config.virtualTemplates[relativeInputPath]?.content === str;
	}

	async compile(str, inputPath) {
		let inst;
		// Virtual template content reuses the cached instance so `data` and `render` share it.
		if (str && !this.#isVirtualTemplateContent(str, inputPath)) {
			// When str has a value, it's being used for permalinks in data
			inst = this._getInstance(str);
		} else {
			// For normal templates, str will be falsy.
			inst = await this.getInstanceFromInputPath(inputPath);
		}

		if (inst?.render) {
			return (data = {}) => {
				// TODO does this do anything meaningful for non-classes?
				// `inst` should have a normalized `render` function from _getInstance

				// Map exports to bundles
				if (data.page?.url) {
					this.addExportsToBundles(inst, data.page.url);
				}

				let functions = bindFunctions(this.config.javascript.functions, data);

				if (this.#isServerTemplate) {
					return this.normalize(inst.render(data, functions));
				}

				// Pages share `inst`, so `this` can change during an async render (`.server.js` avoids this)
				augmentObject(inst, {
					source: data,
					overwrite: false,
				});

				Object.assign(inst, this.getJavaScriptFunctions(inst));

				return this.normalize(inst.render.call(inst, data, functions));
			};
		}
	}

	static shouldSpiderJavaScriptDependencies() {
		return true;
	}
}
