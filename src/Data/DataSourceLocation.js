import { isPlainObject } from "@11ty/eleventy-utils";

const TARGET = Symbol("11ty:dataMapTarget");
const DATA_MAP = Symbol("11ty:dataMap");

// Eleventy-supplied data, mapped as locations in a read-only “file”
export const ELEVENTY_SUPPLIED_PATH = "11ty_readonly";

// Markers are written with a noncharacter placeholder so that `{via` in real content can be escaped
// before the placeholders become markers (see finalizeDataMap)
const MARKER_START = "\uFDD0";

// Computed data, so that the client can tell it apart from other read-only values
export const COMPUTED_PATH = "11ty_computed";

export function stringifyReadonlyLocation(
	label = "",
	value = "",
	path = ELEVENTY_SUPPLIED_PATH,
	cascadePath = "",
	accessPath = "",
) {
	return rememberMarker(
		`${MARKER_START}via::${path}::${label}::${("" + value).length}::${cascadePath}::readonly::${accessPath}}`,
		value,
	);
}

// What each marker stands in for, so that markers in attribute values can be kept from transforms (see stashAttributeMarkers)
const markerValues = new Map();

function rememberMarker(marker, value) {
	markerValues.set(marker, "" + value);
	return marker;
}

const MARKER = new RegExp(`${MARKER_START}via[^}]*}`, "g");
const TAG = /<[a-zA-Z][^\s/>]*(?:"[^"]*"|'[^']*'|[^'">])*>/g;
const ATTRIBUTE = /(\s+)([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const STASH_ATTRIBUTE = "data-ba-via-attrs";

function escapeAttribute(value) {
	return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
}

/* Transforms parse attribute values (a class names an icon, say), so they get the values the markers stand
 * for, with the markers stashed beside them in `data-ba-via-attrs` for restoreAttributeMarkers
 */
export function stashAttributeMarkers(content) {
	if (typeof content !== "string" || !content.includes(MARKER_START)) {
		return content;
	}
	return content.replace(TAG, (tag) => {
		if (!tag.includes(MARKER_START)) {
			return tag;
		}
		let stashed = {};
		let replaced = tag.replace(ATTRIBUTE, (match, space, name, double, single, bare) => {
			let value = double ?? single ?? bare;
			if (!value?.includes(MARKER_START)) {
				return match;
			}
			let plain = escapeAttribute(
				value
					.replace(MARKER, (marker) => markerValues.get(marker) ?? "")
					.replaceAll(MARKER_START, ""),
			);
			stashed[name] = [plain, double === undefined ? escapeAttribute(value) : value];
			return `${space}${name}="${plain}"`;
		});
		let stash = ` ${STASH_ATTRIBUTE}="${encodeURIComponent(JSON.stringify(stashed))}"`;
		return replaced.replace(/\s*\/?>$/, (end) => `${stash}${end}`);
	});
}

// Puts back the markers stashed by stashAttributeMarkers, where a transform left the value as it was
export function restoreAttributeMarkers(content) {
	if (typeof content !== "string" || !content.includes(STASH_ATTRIBUTE)) {
		return content;
	}
	return content.replace(TAG, (tag) => {
		let stashed;
		let attributes = [...tag.matchAll(ATTRIBUTE)];
		let stash = attributes.find(([, , name]) => name === STASH_ATTRIBUTE);
		if (!stash) {
			return tag;
		}
		try {
			stashed = JSON.parse(decodeURIComponent(stash[3] ?? stash[4] ?? stash[5] ?? ""));
		} catch {
			stashed = {};
		}
		return tag.replace(ATTRIBUTE, (match, space, name, double, single, bare) => {
			if (name === STASH_ATTRIBUTE) {
				return "";
			}
			let value = double ?? single ?? bare;
			let [plain, marked] = Object.hasOwn(stashed, name) ? stashed[name] : [];
			if (marked === undefined || value !== plain) {
				return match;
			}
			return `${space}${name}="${marked}"`;
		});
	});
}

// Bumped when the marker grammar changes, see docs/data-location-markers.md
export const DATA_MAP_VERSION = 1;

// Emitted with `{ url, inputPath, outputPath, content }` for each page’s data map.
// Not a `buildawesome#` event, whose listeners are removed at the start of each rebuild
export const DATA_MAP_EVENT = "buildawesome.datamap";

// Data maps cost a second render of every page, so only render them for a listener (the dev server)
export function wantsDataMaps(config) {
	return config?.events?.listenerCount(DATA_MAP_EVENT) > 0;
}

// Escapes `{via` in real content, then turns the placeholders into markers
export function finalizeMarkers(content) {
	if (typeof content !== "string") {
		return content;
	}
	return content.replaceAll("{via", "{\\via").replaceAll(MARKER_START, "{");
}

/* What files hold for the values located in them, keyed by `file#selector` (which names the same value
 * on every page). A page that shows one changed, say by a filter, is edited from this rather than from
 * its text. Recorded as each value is first read in a data map render
 */
const sourceValues = new Map();

function recordSourceValue(location, value) {
	// `page.*` is Eleventy’s, labeled with the file it describes but not written in it. `page.date` and
	// `page.url` are kept, standing in for a `date` or `permalink` that file doesn’t declare. Otherwise a
	// location read-only from the start is in a file that can’t be written (e.g. JavaScript)
	if (!location?.selectorLocation || !hasSourceFile(location)) {
		return;
	}
	// What a `date` or `permalink` added to that file would start from
	let isStandIn = ["page.date", "page.url"].includes(location.selectorLocation);
	// A `fixed` value’s file can’t be written, but a page overriding it starts from what it holds
	if (
		isStandIn ||
		((!location.readonly || location.fixed) && !/^page(\.|\[|$)/.test(location.selectorLocation))
	) {
		sourceValues.set(`${location.filePath}#${location.selectorLocation}`, value);
	}
}

// As text to edit: a date at midnight UTC (e.g. YAML’s `2018-05-01`) as its day
function toEditText(value) {
	if (value instanceof Date) {
		if (Number.isNaN(value.getTime())) {
			return undefined;
		}
		let text = value.toISOString();
		return text.endsWith("T00:00:00.000Z") ? text.slice(0, 10) : text;
	}
	return isWrappablePrimitive(value) ? String(value) : undefined;
}

// `flags` is a comma-separated list, e.g. `readonly,shared`
const READONLY_FILE_MARKER =
	/\{via::((?:[^:}]|:(?!:))+)::((?:[^:}]|:(?!:))+)::\d+::[^:}]*::(?:[^:}]*,)?readonly(?:,[^:}]*)?::[^}]*\}/g;

// `{via-values::…}`: the values in their files of the read-only markers on the page, as URL-encoded JSON
function getValuesMarker(content, pageDate) {
	let values = {};
	let add = (key, value) => {
		// A `date` to add starts from the day the page has
		let text = key.endsWith("#page.date") ? toEditText(value)?.slice(0, 10) : toEditText(value);
		if (text !== undefined) {
			values[key] = text;
		}
	};
	for (let [, filePath, selector] of content.matchAll(READONLY_FILE_MARKER)) {
		let key = `${filePath}#${selector}`;
		if (hasSourceFile({ filePath }) && sourceValues.has(key) && !(key in values)) {
			add(key, sourceValues.get(key));
		}
	}
	// The page’s own `page.date`, which Eleventy supplies when the template has no `date`
	// Keyed by the file a `date` would be added to: the template, or its JSON data file
	if (pageDate?.dataFile && content.includes(`{via::${ELEVENTY_SUPPLIED_PATH}::page.date::`)) {
		add(`${normalizeFilePath(pageDate.dataFile)}#page.date`, pageDate.date);
	}
	return Object.keys(values).length
		? `{via-values::${encodeURIComponent(JSON.stringify(values))}}`
		: "";
}

// `page` is `{ dataFile, date, info }`: where a `date` would be added, the page’s own `page.date`, and its details
export function finalizeDataMap(content, page) {
	if (typeof content !== "string") {
		return content;
	}
	let finalized = finalizeMarkers(restoreAttributeMarkers(content));
	// `{via-page::…}`: the page’s own details, e.g. how its `permalink` is edited, as URL-encoded JSON
	let info = page?.info ? `{via-page::${encodeURIComponent(JSON.stringify(page.info))}}` : "";
	return `{via-version::${DATA_MAP_VERSION}}${info}${getValuesMarker(finalized, page)}${finalized}`;
}

// Marks a subtree as its own cascade root, e.g. a collection entry’s data is named as that
// template names it (`metadata.title`), not as `collections.posts[0].data.metadata.title`
const CASCADE_BASE = Symbol("11ty:cascadeBase");

export function setCascadeBase(node, base = "") {
	if (node && typeof node === "object") {
		Object.defineProperty(node, CASCADE_BASE, { value: base });
	}
	return node;
}

function normalizeFilePath(filePath) {
	return filePath.startsWith("./") ? filePath.slice(2) : filePath;
}

// Eleventy-supplied locations (e.g. `page.url`) labeled with the file they belong to
export function deferLocationsToFile(node, filePath) {
	if (node instanceof ObjectLocation || ArgumentHelper.hasLocation(node)) {
		if (node.location.filePath !== ELEVENTY_SUPPLIED_PATH) {
			return node;
		}
		return new ObjectLocation({
			filePath: normalizeFilePath(filePath),
			selectorLocation: node.location.selectorLocation,
			cascadePath: node.location.selectorLocation,
			readonly: true,
			fixed: true,
		});
	}

	if (Array.isArray(node)) {
		return node.map((entry) => deferLocationsToFile(entry, filePath));
	}

	if (isPlainObject(node)) {
		let copy = {};
		for (let key in node) {
			copy[key] = deferLocationsToFile(node[key], filePath);
		}
		return copy;
	}

	return node;
}

export function wrapContentLocation(filePath, content) {
	filePath = normalizeFilePath(filePath);
	return `${MARKER_START}via-start::${filePath}::content}${content}${MARKER_START}via-end}`;
}

// Stored in the location tree for objects that are not plain objects or arrays (e.g. Date)
export class ObjectLocation {
	constructor(location) {
		this.location = location;
	}
}

// Sentinels stand in for a file path when there is no file to edit
function hasSourceFile(location) {
	return Boolean(
		location.filePath &&
		location.filePath !== ELEVENTY_SUPPLIED_PATH &&
		location.filePath !== COMPUTED_PATH,
	);
}

function stringifyLabel(locations) {
	let labels = locations.map((location) => {
		if (!location.filePath || location.filePath === ELEVENTY_SUPPLIED_PATH) {
			// Already labeled read-only by the marker
			return location.selectorLocation || location.label;
		}
		return `${location.filePath}#${location.selectorLocation}`;
	});

	// The same source can arrive from more than one argument
	return Array.from(new Set(labels)).join(",");
}

// Stored in the location tree for computed data and other values that cannot be edited
export class ReadonlyLocation {
	constructor(label, path = ELEVENTY_SUPPLIED_PATH) {
		this.label = label;
		this.path = path;
	}
}

function createLocationClass(Base) {
	return class extends Base {
		constructor(val, location) {
			super(val);
			this.original = val;
			this.location = location;
		}

		getLocation() {
			let {
				filePath,
				selectorLocation,
				label,
				path,
				cascadePath,
				readonly,
				fixed,
				shared,
				accessPath,
			} = this.location;
			if (filePath && !hasSourceFile(this.location)) {
				return stringifyReadonlyLocation(
					selectorLocation,
					this.original,
					filePath,
					cascadePath,
					accessPath,
				);
			}
			if (!filePath) {
				return stringifyReadonlyLocation(label, this.original, path, cascadePath, accessPath);
			}

			let flags = [readonly && "readonly", fixed && "fixed", shared && "shared"]
				.filter(Boolean)
				.join(",");
			return rememberMarker(
				`${MARKER_START}via::${filePath}::${selectorLocation}::${("" + this.original).length}::${cascadePath || ""}::${flags}::${accessPath || ""}}`,
				this.original,
			);
		}

		getOriginalValue() {
			return this.original;
		}

		toString() {
			return this.getLocation();
		}

		[Symbol.toPrimitive]() {
			return this.original;
		}
	};
}

const StringLocation = createLocationClass(String);
const NumberLocation = createLocationClass(Number);
const BooleanLocation = createLocationClass(Boolean);

// Note that wrappers are always truthy in templates (including `""`, `0`, and `false`)
function isWrappablePrimitive(val) {
	return typeof val === "string" || typeof val === "number" || typeof val === "boolean";
}

// Only values that can be written back to a file are tracked: the rest are left as they are
function isWritable(location) {
	return hasSourceFile(location) && !location.fixed;
}

function createLocation(val, location) {
	if (!isWritable(location)) {
		return val;
	}
	if (typeof val === "number") {
		return new NumberLocation(val, location);
	}
	if (typeof val === "string") {
		return new StringLocation(val, location);
	}
	if (typeof val === "boolean") {
		return new BooleanLocation(val, location);
	}
}

/* The values under a location node that can be written back to a file, each a copy named for its path in the
 * cascade (`metadata.title` of a `metadata` read whole), so it’s edited as the property it is
 */
export function getWritableLocations(node, path, found = []) {
	if (node instanceof ObjectLocation) {
		if (isWritable(node.location)) {
			found.push(new ObjectLocation({ ...node.location, cascadePath: path }));
		}
	} else if (ArgumentHelper.hasLocation(node)) {
		if (isWritable(node.location)) {
			found.push(createLocation(node.getOriginalValue(), { ...node.location, cascadePath: path }));
		}
	} else if (isContainer(node)) {
		let isArray = Array.isArray(node);
		for (let [key, child] of Object.entries(node)) {
			getWritableLocations(child, DataMap.cascadePath(path, key, isArray), found);
		}
	}
	return found;
}

// `shared`: from global or directory data, which more than one template uses. `readonly` here is the
// file’s, which can’t be written, so the value is `fixed` too: a page can only override it
export function LocationFactory(val, filePath, selectorLocation, readonly = false, shared = false) {
	return createLocation(val, {
		filePath,
		selectorLocation,
		...(readonly ? { readonly, fixed: true } : {}),
		...(shared ? { shared } : {}),
	});
}

// Sources of objects (e.g. Date) that came from located data or from filters with located arguments
// Keyed by a Proxy so the same object reused outside of the data map render is not labeled
const objectSources = new WeakMap();

function isContainer(obj) {
	return Array.isArray(obj) || isPlainObject(obj);
}

// Shallow copy without frozen property descriptors
function thaw(obj) {
	let copy = Array.isArray(obj) ? [] : {};
	for (let [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(obj))) {
		if (Array.isArray(obj) && key === "length") {
			continue;
		}
		descriptor.configurable = true;
		if ("value" in descriptor) {
			descriptor.writable = true;
		}
		Object.defineProperty(copy, key, descriptor);
	}
	return copy;
}

// Wraps real data so templates get location-aware primitives and filters can recover the real values
export class DataMap {
	static #active = false;
	// Each source node’s located values, built once and kept for the build, as the same collection is passed to
	// filters on every page: node => its index (see `#getIndex`). Cleared as each build starts
	static #indexes = new WeakMap();
	// Each argument’s registered descendants, kept for the build the same way: node => `[{ target, …paths, entries }]`
	static #descendants = new WeakMap();
	// Nodes the index walks have visited, for tests
	static #indexVisits = 0;

	#proxies = new WeakMap();
	#nodes = new WeakMap();
	#cascadePaths = new WeakMap();
	#frozenProxies = new WeakMap();
	#objectProxies = new WeakMap();
	#handler;

	constructor() {
		DataMap.#active = true;

		this.#handler = {
			get: (target, key) => {
				if (key === TARGET) {
					return target;
				}
				if (key === DATA_MAP) {
					return this;
				}

				let value = Reflect.get(target, key);
				if (typeof key === "symbol") {
					return value;
				}

				// Proxy invariant: non-configurable read-only properties must return the same value
				let descriptor = Object.getOwnPropertyDescriptor(target, key);
				if (descriptor && !descriptor.configurable && !descriptor.writable) {
					return value;
				}

				let node = this.#nodes.get(target);
				let paths = this.#cascadePaths.get(target) || {};
				let isArray = Array.isArray(target);
				return this.wrap(
					value,
					isContainer(node) ? node[key] : undefined,
					DataMap.cascadePath(paths.accessPath, key, isArray),
					DataMap.cascadePath(paths.cascadePath, key, isArray),
				);
			},
		};
	}

	static create(data, locations) {
		return new DataMap().wrap(data, locations);
	}

	// How the value is named in the data cascade, e.g. `metadata.title` or `collections.posts[0].data.tags[1]`
	static cascadePath(parentPath, key, isArray) {
		if (isArray) {
			return `${parentPath || ""}[${key}]`;
		}
		return parentPath ? `${parentPath}.${key}` : key;
	}

	// With a `source` (a render’s data, e.g. a Nunjucks context’s `ctx`), whether that render is a data map’s
	static isActive(source) {
		if (!DataMap.#active) {
			return false;
		}
		return source === undefined || DataMap.#isMapped(source);
	}

	// A build is starting, whose data (and so its source nodes) may have changed since the last
	static clearIndexCache() {
		DataMap.#indexes = new WeakMap();
		DataMap.#descendants = new WeakMap();
		markerValues.clear();
	}

	// For tests: how many nodes the index walks have visited
	static get indexVisits() {
		return DataMap.#indexVisits;
	}

	// Whether a render’s data holds a data map’s values, checked once for each object
	static #mappedSources = new WeakMap();
	static #isMapped(source) {
		if (!source || typeof source !== "object") {
			return false;
		}
		let mapped = DataMap.#mappedSources.get(source);
		if (mapped === undefined) {
			mapped = Boolean(DataMap.find([source]));
			DataMap.#mappedSources.set(source, mapped);
		}
		return mapped;
	}

	static find(args) {
		for (let arg of args) {
			if (arg && typeof arg === "object" && arg[DATA_MAP]) {
				return arg[DATA_MAP];
			}
			// A new container of wrapped values, e.g. another filter’s result, as `unwrap` reads one
			if (isContainer(arg)) {
				for (let descriptor of Object.values(Object.getOwnPropertyDescriptors(arg))) {
					let entry = descriptor.value;
					if (entry && typeof entry === "object" && entry[DATA_MAP]) {
						return entry[DATA_MAP];
					}
				}
			}
		}
	}

	wrap(value, node, accessPath = "", cascadePath = accessPath) {
		if (node && typeof node === "object" && CASCADE_BASE in node) {
			cascadePath = node[CASCADE_BASE];
		}

		if (isWrappablePrimitive(value)) {
			if (ArgumentHelper.hasLocation(node) || node instanceof ObjectLocation) {
				let location = { cascadePath, ...node.location, accessPath };
				// Changed since it was read from its file (e.g. by a preprocessor): read-only as shown, and
				// edited from what the file holds, as a filter’s result is
				if (ArgumentHelper.hasLocation(node) && node.getOriginalValue() !== value) {
					recordSourceValue(node.location, node.getOriginalValue());
					return createLocation(value, { ...location, readonly: true });
				}
				recordSourceValue(node.location, value);
				return createLocation(value, location);
			}
			if (node instanceof ReadonlyLocation) {
				return createLocation(value, {
					label: node.label,
					path: node.path,
					cascadePath,
					accessPath,
				});
			}
			return value;
		}

		// A `date` declared as a string in a data file is a Date here
		let objectLocation =
			node instanceof ObjectLocation || ArgumentHelper.hasLocation(node)
				? { cascadePath, ...node.location, accessPath }
				: undefined;
		if (objectLocation && value && typeof value === "object" && !isContainer(value)) {
			let byPath = this.#objectProxies.get(value);
			if (!byPath) {
				byPath = new Map();
				this.#objectProxies.set(value, byPath);
			}
			if (!byPath.has(accessPath)) {
				recordSourceValue(node.location, value);
				byPath.set(accessPath, createSourceProxy(value, [objectLocation]));
			}
			return byPath.get(accessPath);
		}

		if (!isContainer(value) || !isContainer(node)) {
			return value;
		}

		// Proxy invariants prevent wrapping properties of frozen objects, so wrap a copy (cached per location: `eleventy` and `buildawesome` share an object)
		if (Object.isFrozen(value)) {
			let cached = this.#frozenProxies.get(node);
			if (cached?.value !== value) {
				let copy = thaw(value);
				this.#nodes.set(copy, node);
				this.#cascadePaths.set(copy, { accessPath, cascadePath });
				cached = { value, proxy: new Proxy(copy, this.#handler) };
				this.#frozenProxies.set(node, cached);
			}
			return cached.proxy;
		}

		let proxy = this.#proxies.get(value);
		if (!proxy) {
			this.#nodes.set(value, node);
			this.#cascadePaths.set(value, { accessPath, cascadePath });
			proxy = new Proxy(value, this.#handler);
			this.#proxies.set(value, proxy);
		}
		return proxy;
	}

	// A container’s descendants with their nodes and paths, in walk order, each with its parent’s index
	static #getDescendants(target, node, paths) {
		let entries = [];
		let seen = new Set([target]);
		let walk = (target, node, paths, parent) => {
			let isArray = Array.isArray(target);
			for (let key in node) {
				if (!isContainer(node[key])) {
					continue;
				}
				let descriptor = Object.getOwnPropertyDescriptor(target, key);
				if (!descriptor || !("value" in descriptor) || seen.has(descriptor.value)) {
					continue;
				}
				seen.add(descriptor.value);
				let childPaths = {
					accessPath: DataMap.cascadePath(paths.accessPath, key, isArray),
					cascadePath: DataMap.cascadePath(paths.cascadePath, key, isArray),
				};
				let index = entries.length;
				entries.push({ target: descriptor.value, node: node[key], paths: childPaths, parent });
				if (isContainer(descriptor.value) && isContainer(node[key])) {
					walk(descriptor.value, node[key], childPaths, index);
				}
			}
		};
		walk(target, node, paths, -1);
		return entries;
	}

	// The descendant walk is kept for the build, as the same collection is passed to filters on every page
	static #getCachedDescendants(target, node, paths) {
		let cached = DataMap.#descendants
			.get(node)
			?.find(
				(entry) =>
					entry.target === target &&
					entry.accessPath === paths.accessPath &&
					entry.cascadePath === paths.cascadePath,
			);
		if (!cached) {
			cached = {
				target,
				accessPath: paths.accessPath,
				cascadePath: paths.cascadePath,
				entries: DataMap.#getDescendants(target, node, paths),
			};
			let list = DataMap.#descendants.get(node) || [];
			list.push(cached);
			DataMap.#descendants.set(node, list);
		}
		return cached.entries;
	}

	// Index descendants without triggering getters (e.g. `templateContent`)
	#register(target, node, paths = {}) {
		if (!isContainer(target) || !isContainer(node)) {
			return;
		}
		if (!this.#nodes.has(target)) {
			this.#nodes.set(target, node);
			this.#cascadePaths.set(target, paths);
		}
		// One registered already is not walked into, nor is anything under it
		let skipped = new Set();
		let entries = DataMap.#getCachedDescendants(target, node, paths);
		for (let index = 0; index < entries.length; index++) {
			let entry = entries[index];
			if (skipped.has(entry.parent) || this.#nodes.has(entry.target)) {
				skipped.add(index);
				continue;
			}
			if (isContainer(entry.target) && isContainer(entry.node)) {
				this.#nodes.set(entry.target, entry.node);
				this.#cascadePaths.set(entry.target, entry.paths);
			}
		}
	}

	registerArguments(args) {
		for (let arg of args) {
			let target = arg?.[TARGET];
			if (target) {
				this.#register(target, this.#nodes.get(target), this.#cascadePaths.get(target));
			}
		}
	}

	// Values copied into new containers are matched by value against the arguments’ locations
	rewrapFromArguments(result, args) {
		this.registerArguments(args);

		let sourceNodes = args
			.map((arg) => this.#sourceNode(arg?.[TARGET]))
			.filter((entry) => isContainer(entry?.node));

		return this.rewrap(result, new Map(), sourceNodes);
	}

	// Where a string returned from a filter lives in its arguments’ data, when that is unambiguous
	locateValue(value, args) {
		if (typeof value !== "string" || !value) {
			return;
		}

		this.registerArguments(args);
		let sourceNodes = args
			.map((arg) => this.#sourceNode(arg?.[TARGET]))
			.filter((entry) => isContainer(entry?.node));

		return DataMap.#getLookup(sourceNodes)(value);
	}

	#sourceNode(target) {
		if (target) {
			return { node: this.#nodes.get(target), ...this.#cascadePaths.get(target) };
		}
	}

	/* One source node’s located values, from one walk of its tree: `{ values, containers }`, `values` each
	 * located value to where it’s found, in the order visited (`{ key, node, paths, parent }`, `key` its
	 * `${filePath}#${selectorLocation}` and `parent` the container it was found in), `containers` those walked.
	 * Paths are built only for what’s found, when asked for. Kept for the node while its paths stay the same
	 */
	static #getIndex(entry) {
		let cached = DataMap.#indexes.get(entry.node);
		if (
			cached &&
			cached.accessPath === entry.accessPath &&
			cached.cascadePath === entry.cascadePath
		) {
			return cached;
		}

		let values = new Map();
		let containers = new Set();
		// A node’s paths, built the first time something found under it asks
		let childPaths = (parentPaths, key, isArray) => {
			let paths;
			return () =>
				(paths ??= {
					accessPath: DataMap.cascadePath(parentPaths().accessPath, key, isArray),
					cascadePath: DataMap.cascadePath(parentPaths().cascadePath, key, isArray),
				});
		};
		let basePaths = (parentPaths, base) => {
			let paths;
			return () => (paths ??= { ...parentPaths(), cascadePath: base });
		};
		let walk = (node, paths, parent) => {
			DataMap.#indexVisits++;
			if (CASCADE_BASE in Object(node)) {
				paths = basePaths(paths, node[CASCADE_BASE]);
			}
			if (ArgumentHelper.hasLocation(node)) {
				if (node.location.filePath) {
					let value = node.getOriginalValue();
					let { filePath, selectorLocation } = node.location;
					let visits = values.get(value);
					if (!visits) {
						visits = [];
						values.set(value, visits);
					}
					visits.push({ key: `${filePath}#${selectorLocation}`, node, paths, parent });
				}
			} else if (isContainer(node) && !containers.has(node)) {
				containers.add(node);
				let isArray = Array.isArray(node);
				for (let key of Object.keys(node)) {
					walk(node[key], childPaths(paths, key, isArray), node);
				}
			}
		};
		walk(entry.node, () => entry);

		let index = {
			accessPath: entry.accessPath,
			cascadePath: entry.cascadePath,
			values,
			containers,
		};
		DataMap.#indexes.set(entry.node, index);
		return index;
	}

	/* Where a value lives among source nodes, when unambiguous: as one walk of them all in order would find it,
	 * skipping containers an earlier one walked, and the last place a location is reached naming it. Not a
	 * value found at more than one location. Each node’s index is built once, however many values are looked up
	 */
	static #getLookup(sourceNodes) {
		let indexes = sourceNodes.map((entry) => DataMap.#getIndex(entry));
		return (value) => {
			let found = new Map();
			indexes.forEach((index, at) => {
				for (let visit of index.values.get(value) || []) {
					if (
						visit.parent &&
						indexes.slice(0, at).some((earlier) => earlier.containers.has(visit.parent))
					) {
						continue;
					}
					found.set(visit.key, visit);
				}
			});
			if (found.size === 1) {
				let { node, paths } = found.values().next().value;
				return { ...paths(), ...node.location };
			}
		};
	}

	// One lookup for each set of source nodes in a call, however many of its values it’s asked for
	static #lookups = new WeakMap();
	static #lookupFor(sourceNodes) {
		let lookup = DataMap.#lookups.get(sourceNodes);
		if (!lookup) {
			lookup = DataMap.#getLookup(sourceNodes);
			DataMap.#lookups.set(sourceNodes, lookup);
		}
		return lookup;
	}

	// Re-wrap objects returned from filters by identity, including those nested in new arrays and plain objects
	rewrap(value, seen = new Map(), sourceNodes = []) {
		if (!value || typeof value !== "object" || value[TARGET]) {
			return value;
		}
		if (this.#nodes.has(value)) {
			let paths = this.#cascadePaths.get(value) || {};
			return this.wrap(value, this.#nodes.get(value), paths.accessPath, paths.cascadePath);
		}
		if (!isContainer(value) || Object.isFrozen(value)) {
			return value;
		}
		if (seen.has(value)) {
			return seen.get(value);
		}
		seen.set(value, value);

		let changed = false;
		let copy;
		if (Array.isArray(value)) {
			copy = value.map((entry) => {
				// Strings copied into a new array, e.g. `tags.filter(…)`
				if (typeof entry === "string" && entry) {
					let location = DataMap.#lookupFor(sourceNodes)(entry);
					if (location) {
						changed = true;
						return createLocation(entry, location);
					}
				}

				let wrapped = this.rewrap(entry, seen, sourceNodes);
				if (wrapped !== entry) {
					changed = true;
				}
				return wrapped;
			});
		} else {
			// Copy descriptors so getters are not triggered
			copy = {};
			let descriptors = Object.entries(Object.getOwnPropertyDescriptors(value));
			let siblingNodes = descriptors
				.map(([, descriptor]) => descriptor.value)
				.filter((entry) => entry && typeof entry === "object" && this.#nodes.has(entry))
				.map((entry) => this.#sourceNode(entry));

			// Built once for this object, from the indexes its siblings and the arguments already have
			let lookup;
			for (let [key, descriptor] of descriptors) {
				if (typeof descriptor.value === "string" && descriptor.value) {
					// Strings copied out of sibling data, e.g. `Object.assign({ data }, data.eleventyNavigation)`
					lookup ??= DataMap.#getLookup([...siblingNodes, ...sourceNodes]);
					let location = lookup(descriptor.value);
					if (location) {
						changed = true;
						descriptor.value = createLocation(descriptor.value, location);
					}
				} else if ("value" in descriptor) {
					let wrapped = this.rewrap(descriptor.value, seen, sourceNodes);
					if (wrapped !== descriptor.value) {
						changed = true;
						descriptor.value = wrapped;
					}
				}
				Object.defineProperty(copy, key, descriptor);
			}
		}

		if (!changed) {
			return value;
		}
		seen.set(value, copy);
		return copy;
	}
}

// Printed as a read-only marker, because the printed text is not the source value
function createSourceProxy(target, locations) {
	let getMarker = () => {
		// One known source: keep the file and its bare selector, flagged read-only
		if (locations.length === 1 && isWritable(locations[0])) {
			return new StringLocation(String(target), { ...locations[0], readonly: true }).getLocation();
		}
		return String(target);
	};

	let proxy = new Proxy(target, {
		get(target, key) {
			if (key === TARGET) {
				return target;
			}
			if (key === "toString") {
				return getMarker;
			}
			if (key === Symbol.toPrimitive) {
				return (hint) => (hint === "number" ? Number(target) : getMarker());
			}

			let value = Reflect.get(target, key);
			let descriptor = Object.getOwnPropertyDescriptor(target, key);
			if (descriptor && !descriptor.configurable && !descriptor.writable) {
				return value;
			}
			// Methods like Date#getTime require the original object
			return typeof value === "function" ? value.bind(target) : value;
		},
	});

	objectSources.set(proxy, locations);
	return proxy;
}

export class ArgumentHelper {
	static hasLocation(obj) {
		return (
			obj instanceof StringLocation ||
			obj instanceof NumberLocation ||
			obj instanceof BooleanLocation
		);
	}

	static #unwrapValue(value) {
		if (this.hasLocation(value)) {
			return value.getOriginalValue();
		}
		return (value && typeof value === "object" && value[TARGET]) || value;
	}

	// Object properties by descriptor, so no getter (e.g. `templateContent`) runs; array items in data have none
	static #hasWrappedEntry(value) {
		if (Array.isArray(value)) {
			return value.some((entry) => this.#unwrapValue(entry) !== entry);
		}
		for (let key of Reflect.ownKeys(value)) {
			let descriptor = Object.getOwnPropertyDescriptor(value, key);
			if (
				descriptor &&
				"value" in descriptor &&
				this.#unwrapValue(descriptor.value) !== descriptor.value
			) {
				return true;
			}
		}
		return false;
	}

	// Also unwraps one level into template literals like `[a, b]` or `{ key: a }`
	static unwrap(value) {
		// Nothing is located until a data map exists
		if (!DataMap.isActive()) {
			return value;
		}
		let raw = this.#unwrapValue(value);
		if (raw !== value || !isContainer(value)) {
			return raw;
		}
		// Most containers hold nothing wrapped: find that without a copy
		if (!this.#hasWrappedEntry(value)) {
			return value;
		}

		let changed = false;
		let copy = Array.isArray(value) ? [] : {};
		for (let [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
			if ("value" in descriptor) {
				let entry = this.#unwrapValue(descriptor.value);
				if (entry !== descriptor.value) {
					changed = true;
					descriptor.value = entry;
				}
			}
			Object.defineProperty(copy, key, descriptor);
		}
		return changed ? copy : value;
	}

	static #hasObjectSource(arg) {
		return Boolean(arg) && typeof arg === "object" && objectSources.has(arg);
	}

	static #getSourceLocations(args) {
		let locations = [];
		let seen = new Set();
		let add = (location) => {
			let key = `${location.filePath || location.path}#${location.selectorLocation || location.label}`;
			if (!seen.has(key)) {
				seen.add(key);
				locations.push(location);
			}
		};
		for (let arg of args) {
			if (this.hasLocation(arg)) {
				add(arg.location);
			} else if (this.#hasObjectSource(arg)) {
				objectSources.get(arg).forEach(add);
			}
		}
		return locations;
	}

	static #rewrapResult(result, args, dataMap) {
		if (isWrappablePrimitive(result)) {
			let locations = this.#getSourceLocations(args);
			if (locations.length === 0) {
				// A string taken out of an argument’s data, e.g. `tags | first`
				let location = dataMap?.locateValue(result, args);
				return location ? createLocation(result, location) : result;
			}

			// Unchanged value keeps its (editable) location
			let located = args.filter((arg) => this.hasLocation(arg));
			if (
				locations.length === 1 &&
				located.length === 1 &&
				located[0].getOriginalValue() === result
			) {
				return createLocation(result, located[0].location);
			}

			// One known source: keep the file and its bare selector, flagged read-only
			if (locations.length === 1 && hasSourceFile(locations[0])) {
				// What its file holds, to edit in its place (e.g. a list item that never went through `wrap`)
				if (located.length === 1) {
					recordSourceValue(located[0].location, located[0].getOriginalValue());
				}
				return createLocation(result, { ...locations[0], readonly: true });
			}

			// Values derived only from computed data are still computed
			let path = locations.every((location) => location.path === COMPUTED_PATH)
				? COMPUTED_PATH
				: undefined;
			return createLocation(result, {
				label: stringifyLabel(locations),
				path,
				cascadePath: locations.length === 1 ? locations[0].cascadePath : "",
				accessPath: locations.length === 1 ? locations[0].accessPath : "",
			});
		}

		if (result && typeof result === "object" && !isContainer(result)) {
			let locations = this.#getSourceLocations(args);
			if (locations.length === 0) {
				return result;
			}
			return createSourceProxy(result, locations);
		}

		if (dataMap && result && typeof result === "object") {
			return dataMap.rewrapFromArguments(result, args);
		}

		return result;
	}

	/**
	 * @param {Function} callback
	 * @param {object} [options]
	 * @param {boolean} [options.async] - A Nunjucks async filter, whose last argument is a callback
	 * @param {Function} [options.toPrimitive] - The string to locate for a result like a Nunjucks `SafeString`
	 */
	static wrapFilter(callback, options = {}) {
		let { async: isNunjucksAsync, toPrimitive } = options;

		/** @this {{ ctx?: object }} */
		return function (...args) {
			// A normal render running beside the data map renders has nothing to unwrap
			if (!DataMap.isActive(this?.ctx)) {
				return callback.call(this, ...args);
			}

			let rawArgs = args.map((arg) => ArgumentHelper.unwrap(arg));
			if (rawArgs.every((raw, index) => raw === args[index])) {
				return callback.call(this, ...args);
			}

			let dataMap = DataMap.find(args);
			let rewrap = (result) => {
				let primitive = toPrimitive?.(result) ?? result;
				let rewrapped = ArgumentHelper.#rewrapResult(primitive, args, dataMap);
				return rewrapped === primitive ? result : rewrapped;
			};

			if (isNunjucksAsync) {
				let cb = rawArgs.pop();
				args = args.slice(0, -1);
				return callback.call(this, ...rawArgs, (err, result) =>
					cb(err, err ? result : rewrap(result)),
				);
			}

			let result = callback.call(this, ...rawArgs);
			if (result instanceof Promise) {
				return result.then(rewrap);
			}
			// liquidjs runs generator filters (e.g. `sort`, `where`) itself: re-wrap what they return
			if (Object.prototype.toString.call(result) === "[object Generator]") {
				return (function* () {
					return rewrap(yield* result);
				})();
			}
			return rewrap(result);
		};
	}
}
