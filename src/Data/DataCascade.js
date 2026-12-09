import { isPlainObject, DeepCopy, Merge } from "@11ty/eleventy-utils";
import lodash from "@11ty/lodash-custom";

import {
	COMPUTED_PATH,
	ELEVENTY_SUPPLIED_PATH,
	LocationFactory,
	ObjectLocation,
	ReadonlyLocation,
} from "./DataSourceLocation.js";
import { applySidecar, getDataFileSidecarPath } from "./Editable.js";

// A list’s own location, beside its items’ (see `getListLocation`)
const LIST_LOCATION = Symbol("list location");

const { set: lodashSet, get: lodashGet } = lodash;

export class DataCascadeManager {
	static FLAGS = {
		DATA_LOCATION: "INTERNAL_DATA_LOCATION_MAPPING",
	};

	#factoryEnabled = false;

	constructor() {
		this.dataCascades = new Map();
	}

	setEnabled(isEnabled) {
		this.#factoryEnabled = Boolean(isEnabled);
	}

	has(templatePath) {
		return this.dataCascades.has(templatePath);
	}

	factory() {
		if (!this.#factoryEnabled) {
			return;
		}
		return new DataCascade();
	}

	create(templatePath) {
		let cascade = this.factory();
		if (!cascade) {
			return;
		}

		this.dataCascades.set(templatePath, cascade);
		return cascade;
	}

	get(templatePath) {
		if (!this.#factoryEnabled) {
			return;
		}

		if (!this.has(templatePath)) {
			throw new Error("Internal error: missing data cascade for " + templatePath);
		}

		return this.dataCascades.get(templatePath);
	}

	reset() {
		this.dataCascades = new Map();
	}
}

export class DataCascade {
	static READ_ONLY_KEY = "11ty:readonly";
	static ELEVENTY_SUPPLIED_PATH = ELEVENTY_SUPPLIED_PATH;

	constructor() {
		this.dataSourceLocations = {};
		// Dotted path => what a later value there replaced, e.g. a page’s `title` over directory data’s
		this.shadowed = new Map();
	}

	// What a location in the tree says about the value it names: its file and selector, and what it held
	static #describe(node) {
		if (typeof node === "function") {
			return { computed: true };
		}
		let location = node?.location;
		if (!location?.filePath || location.filePath.startsWith("11ty")) {
			return;
		}
		return {
			filePath: location.filePath,
			selectorLocation: location.selectorLocation,
			value: node.getOriginalValue?.(),
		};
	}

	static #isLeaf(node) {
		return typeof node === "function" || Array.isArray(node) || Boolean(node?.location);
	}

	/* Where `source` replaces what `target` has from another file, as merging it will: a value or a function
	 * (computed). Not a list, which a list merged adds to, or which an `override:` key replaces whole
	 */
	#recordShadowed(target, source, path = []) {
		if (!isPlainObject(target) || !isPlainObject(source)) {
			return;
		}
		for (let key of Object.keys(source)) {
			let isOverride = key.startsWith("override:");
			let name = isOverride ? key.slice("override:".length) : key;
			let replaced = target[name];
			let value = source[key];
			if (replaced === undefined) {
				continue;
			}
			if (!DataCascade.#isLeaf(value)) {
				this.#recordShadowed(replaced, value, [...path, name]);
				continue;
			}
			if (Array.isArray(value) || Array.isArray(replaced)) {
				continue;
			}
			let hidden = DataCascade.#describe(replaced);
			let by = DataCascade.#describe(value);
			if (hidden && by?.filePath && hidden.filePath !== by.filePath) {
				this.shadowed.set([...path, name].join("."), hidden);
			}
		}
	}

	static deepThaw(target) {
		if (Array.isArray(target)) {
			return target.map((entry) => this.deepThaw(entry));
		}

		if (isPlainObject(target)) {
			if (Object.isFrozen(target)) {
				let thawed = {};
				for (let key in target) {
					thawed[key] = this.deepThaw(target[key]);
				}
				return thawed;
			}

			// reuse existing
			for (let key in target) {
				target[key] = this.deepThaw(target[key]);
			}
		}
		return target;
	}

	// Global Data and Template Data Cascade combine
	mergeWithUpstreamDataCascade(...upstreamDataCascades) {
		let locations = upstreamDataCascades.filter(Boolean).map((entry) => entry.getLocations());
		if (locations.length > 0) {
			this.#recordShadowed(Merge({}, ...locations), this.dataSourceLocations);
			// With `override:` keys (e.g. `override:tags` in front matter) replacing what they name, as data does
			this.dataSourceLocations = Merge({}, ...locations, this.dataSourceLocations);
		}
	}

	assignFromUpstreamDataCascade(...upstreamDataCascades) {
		let locations = upstreamDataCascades.filter(Boolean).map((entry) => entry.getLocations());
		if (locations.length > 0) {
			this.dataSourceLocations = Object.assign({}, ...locations, this.dataSourceLocations);
		}
	}

	/* `readonly`: the file is known but cannot be written to, e.g. the `data` export of a `.11ty.js` template.
	 * With `sidecar`, the file patched by it, each value located in whichever of the two it came from
	 */
	mergeTopLevel(data, sourceFilePath, options = {}, sidecar) {
		let own = DataCascade.getMappingObject(
			data,
			sourceFilePath || DataCascade.READ_ONLY_KEY,
			"",
			options,
		);
		if (!sidecar) {
			this.#recordShadowed(this.dataSourceLocations, own);
			DeepCopy(this.dataSourceLocations, own);
			return;
		}
		let edited = DataCascade.getMappingObject(sidecar.data, sidecar.path, "", sidecar.options);
		let patched = applySidecar(own, edited);
		this.#recordShadowed(this.dataSourceLocations, patched);
		// After, so a value the sidecar hides names its own file rather than directory data
		this.#recordShadowed(own, edited);
		DeepCopy(this.dataSourceLocations, patched);
	}

	// Data files a sidecar can patch: JSON and JavaScript. Anything else (e.g. YAML through a data extension) is read-only
	static getDataFileOptions(filePath) {
		return { readonly: !getDataFileSidecarPath(filePath) };
	}

	// With `sidecar`, the file patched by it, each value located in whichever of the two it came from
	mergeToLocation(data, location, sourceFilePath, dataSourceSelector, options = {}, sidecar) {
		let target = lodashGet(this.dataSourceLocations, location);
		let source = DataCascade.getMappingObject(
			data,
			sourceFilePath || DataCascade.READ_ONLY_KEY,
			dataSourceSelector,
			options,
		);
		if (sidecar) {
			source = applySidecar(
				source,
				DataCascade.getMappingObject(sidecar.data, sidecar.path, "", { shared: options.shared }),
			);
		}

		let merged = DeepCopy(target, source);
		lodashSet(this.dataSourceLocations, location, merged);
	}

	markLocationAsComputed(location) {
		lodashSet(this.dataSourceLocations, location, new ReadonlyLocation(location, COMPUTED_PATH));
	}

	// Name a value for the declaration it came from, e.g. `page.url` is declared as `permalink`
	setCascadePath(selector, cascadePath, readonly = false) {
		let node = this.getLocation(selector);
		if (node?.location) {
			lodashSet(
				this.dataSourceLocations,
				selector,
				new ObjectLocation({ ...node.location, cascadePath, readonly }),
			);
		}
	}

	getLocation(selector) {
		return lodashGet(this.dataSourceLocations, selector);
	}

	// Defer to an upstream location, e.g. `page.date` points to `date`
	setLocation(selector, node) {
		if (node) {
			lodashSet(this.dataSourceLocations, selector, node);
		}
	}

	getLocations() {
		return this.dataSourceLocations;
	}

	// A bare name where it reads unambiguously (`a.title`), any other key quoted in brackets
	// (`a["my-key"]`, `a["og.image"]`), which both lodash and DataWriter read
	static #getPropertySelector(selector, propName) {
		if (!/^[A-Za-z_$][\w$]*$/.test(propName) && !/^\d+$/.test(propName)) {
			return `${selector}[${JSON.stringify(propName)}]`;
		}
		return selector ? `${selector}.${propName}` : propName;
	}

	// `options.readonly` is a boolean, or a function of the value’s path in its file
	/**
	 * Where a list in the location tree was declared: `{ filePath, selectorLocation, readonly, shared }`, for
	 * an empty one most of all, whose items can’t say. Not for one merged from more than one file
	 *
	 * @param {any} node
	 */
	static getListLocation(node) {
		return Array.isArray(node) ? node[LIST_LOCATION] : undefined;
	}

	static getMappingObject(
		target,
		sourceFilePath,
		dataLocationSelector = "",
		options = {},
		pathSegments = [],
	) {
		if (typeof target === "function") {
			return target;
		} else if (sourceFilePath.startsWith("11ty:")) {
			// readonly/internal mappings
			// internal data may be frozen (think `eleventy` global)
			return DataCascade.deepThaw(target);
		}

		if (sourceFilePath.startsWith("./")) {
			sourceFilePath = sourceFilePath.slice(2);
		}

		let readonly =
			typeof options.readonly === "function"
				? options.readonly(pathSegments)
				: Boolean(options.readonly);

		let primitiveLocation = LocationFactory(
			target,
			sourceFilePath,
			dataLocationSelector,
			readonly,
			options.shared,
		);
		if (primitiveLocation !== undefined) {
			return primitiveLocation;
		}

		if (target && typeof target === "object" && !isPlainObject(target) && !Array.isArray(target)) {
			// e.g. Date
			return new ObjectLocation({
				filePath: sourceFilePath,
				selectorLocation: dataLocationSelector,
				readonly,
				...(readonly ? { fixed: true } : {}),
				...(options.shared ? { shared: true } : {}),
			});
		}

		if (Array.isArray(target)) {
			let mapped = target.map((entry, index) =>
				// Array property [] index
				this.getMappingObject(entry, sourceFilePath, `${dataLocationSelector}[${index}]`, options, [
					...pathSegments,
					index,
				]),
			);
			// The list’s own place, which its items don’t give where it has none
			Object.defineProperty(mapped, LIST_LOCATION, {
				value: {
					filePath: sourceFilePath,
					selectorLocation: dataLocationSelector,
					...(readonly ? { readonly: true } : {}),
					...(options.shared ? { shared: true } : {}),
				},
			});
			return mapped;
		}

		if (isPlainObject(target)) {
			let obj = {};
			for (let propName in target) {
				obj[propName] = this.getMappingObject(
					target[propName],
					sourceFilePath,
					this.#getPropertySelector(dataLocationSelector, propName),
					options,
					[...pathSegments, propName],
				);
			}
			return obj;
		}

		return target;
	}
}
