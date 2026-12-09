import { isPlainObject } from "@11ty/eleventy-utils";

import { LoadContent } from "../Util/Require.js";
import { createDebug } from "../Util/DebugLogUtil.js";
import { getDataFileSidecarPath, getTemplateSidecarPath, isSidecarEnabled } from "./Editable.js";

const debugWarn = createDebug("Warnings");

// Finds and reads the `.$editable.json` sidecars that patch templates, layouts and data files
export class Sidecars {
	#templateConfig;
	#getExtensionMap;
	#cleanup;

	/* `getExtensionMap()` is called only when needed, since TemplateData has none at first; `cleanup(data, file)`
	 * normalizes a sidecar’s data as the data it patches is (e.g. its `tags`)
	 */
	constructor(templateConfig, getExtensionMap, cleanup) {
		this.#templateConfig = templateConfig;
		this.#getExtensionMap = getExtensionMap;
		this.#cleanup = cleanup;
	}

	get #config() {
		return this.#templateConfig.getConfig();
	}

	isEnabled() {
		return isSidecarEnabled(this.#config.experimentalFlags);
	}

	// Where a template’s or layout’s sidecar goes, whether it exists or not
	getTemplatePath(templatePath) {
		return getTemplateSidecarPath(templatePath, this.#getExtensionMap());
	}

	// `{ path, data }` for a template’s sidecar, where it has one
	getForTemplate(templatePath) {
		if (!this.isEnabled()) {
			return;
		}

		// For incremental builds, including the first edit, which creates it
		let expectedPath = this.getTemplatePath(templatePath);
		this.#config.uses?.addDataFiles(templatePath, [expectedPath]);

		let sidecarPath = this.#resolve(expectedPath);
		if (sidecarPath && sidecarPath !== expectedPath) {
			this.#config.uses?.addDataFiles(templatePath, [sidecarPath]);
		}
		return sidecarPath && this.#read(sidecarPath);
	}

	// `{ path, data, options }` for a layout’s sidecar, shared by every page using the layout
	getForLayout(layoutPath) {
		if (!this.isEnabled()) {
			return;
		}
		let sidecarPath = this.#resolve(this.getTemplatePath(layoutPath));
		if (!sidecarPath) {
			return;
		}
		// For incremental builds, through the layout to the templates using it
		this.#config.uses?.addDataFiles(layoutPath, [sidecarPath]);
		let sidecar = this.#read(sidecarPath);
		return sidecar && { ...sidecar, options: { shared: true } };
	}

	// The existing sidecar of a shared data file, JSON or JavaScript (global or directory data)
	getDataFilePath(dataFilePath) {
		if (!this.isEnabled()) {
			return;
		}
		return this.#resolve(getDataFileSidecarPath(dataFilePath));
	}

	getForDataFile(dataFilePath) {
		let sidecarPath = this.getDataFilePath(dataFilePath);
		return sidecarPath && this.#read(sidecarPath);
	}

	// Data file names match case-insensitively (#4224)
	#resolve(sidecarPath) {
		return sidecarPath && this.#templateConfig.existsCache.resolve(sidecarPath);
	}

	// Plain JSON as DataWriter writes it, so never a custom `json` parser
	#read(sidecarPath) {
		let content = LoadContent(sidecarPath);
		if (!content) {
			return;
		}
		let data;
		try {
			data = JSON.parse(content);
		} catch (cause) {
			throw new Error(`Could not parse the sidecar ${sidecarPath}: ${cause.message}`, { cause });
		}
		if (!isPlainObject(data)) {
			debugWarn("Expected %o to hold a JSON object, received %o", sidecarPath, data);
			return;
		}
		return { path: sidecarPath, data: this.#cleanup(data, sidecarPath) };
	}
}
