import { isPlainObject } from "@11ty/eleventy-utils";

export const EDITING_FLAG = "INTERNAL_DATA_LOCATION_MAPPING";

// Loads `.$editable.json` sidecars without live editing, e.g. for files written by hand or by another service
export const SIDECAR_FLAG = "SIDECAR_DATA";

// Live editing writes sidecars, so it loads them too
export function isSidecarEnabled(experimentalFlags) {
	return Boolean(
		experimentalFlags?.includes(SIDECAR_FLAG) || experimentalFlags?.includes(EDITING_FLAG),
	);
}

// The data key listing which properties the dev server can edit, and how
export const EDITABLE_KEY = "$editable";

// Edited values go to a file beside the template (`post.md` → `post.$editable.json`) that patches its front matter
export const SIDECAR_SUFFIX = ".$editable.json";

// Named like a template data file: `post.md` and `post.11ty.js` are both `post.$editable.json`
export function getTemplateSidecarPath(templatePath, extensionMap) {
	let slash = templatePath.lastIndexOf("/");
	let dir = templatePath.slice(0, slash + 1);
	let name = extensionMap.removeTemplateExtension(templatePath.slice(slash + 1));
	return `${dir}${name}${SIDECAR_SUFFIX}`;
}

export function isSidecarPath(file) {
	return file.endsWith(SIDECAR_SUFFIX);
}

// Data files a sidecar can patch: JSON, which DataWriter reads, and JavaScript, whatever it evaluates to
const SIDECAR_DATA_EXTENSIONS = [".json", ".js", ".cjs", ".mjs", ".ts", ".cts", ".mts"];

/* A shared data file’s sidecar beside it (`_data/site.json` and `_data/site.js` → `_data/site.$editable.json`),
 * patching only that file
 */
export function getDataFileSidecarPath(file) {
	let extension = SIDECAR_DATA_EXTENSIONS.find((extension) => file.endsWith(extension));
	if (!extension || isSidecarPath(file)) {
		return;
	}
	return `${file.slice(0, -extension.length)}${SIDECAR_SUFFIX}`;
}

/**
 * `data` patched by a sidecar: its lists and values replace, its objects merge key by key.
 * Used for both data and its locations, so the two agree.
 */
export function applySidecar(data, sidecar) {
	let result = { ...data };
	for (let [key, value] of Object.entries(sidecar)) {
		if (key === "__proto__") {
			continue;
		}
		// Front matter’s own `override:tags` is what the cascade reads for `tags`
		let name = Object.hasOwn(result, `override:${key}`) ? `override:${key}` : key;
		result[name] =
			isPlainObject(value) && isPlainObject(result[name])
				? applySidecar(result[name], value)
				: value;
	}
	return result;
}

// `data` without the values a sidecar replaces, so the sidecar’s win where both are merged
export function withoutSidecarValues(data, sidecar) {
	let result = { ...data };
	for (let [key, value] of Object.entries(sidecar)) {
		if (!Object.hasOwn(result, key)) {
			continue;
		}
		if (isPlainObject(value) && isPlainObject(result[key])) {
			result[key] = withoutSidecarValues(result[key], value);
		} else {
			delete result[key];
		}
	}
	return result;
}

export const EDITABLE_TYPES = ["text", "textarea", "date", "datetime", "boolean", "list"];
const VALUE_TYPES = ["text", "number", "boolean"];

// A day (`2026-10-08`), and an ISO 8601 timestamp with `Z`, an offset, or no zone (`2026-10-08T19:13:54.000Z`)
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_PATTERN =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/;

export function isDay(value) {
	return typeof value === "string" && DAY_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
}

export function isDatetime(value) {
	return (
		typeof value === "string" && DATETIME_PATTERN.test(value) && !Number.isNaN(Date.parse(value))
	);
}

// Whether a `default` suits the type its entry gives it: what the field would be saved as
function fitsDefault(options, value) {
	let type = TYPE_ALIASES[options.type] ?? options.type;
	let valueType = options.valueType ?? type;
	if (valueType === "boolean") {
		return typeof value === "boolean";
	}
	if (valueType === "number") {
		return typeof value === "number" && Number.isFinite(value);
	}
	if (type === "list") {
		return Array.isArray(value);
	}
	if (type === "date") {
		return isDay(value);
	}
	if (type === "datetime") {
		return isDatetime(value);
	}
	// Text, or a custom type saved as text
	if (type || options.valueType) {
		return typeof value === "string";
	}
	// No type to say otherwise: a value, or a list, but not an object
	return Array.isArray(value) || (value !== null && typeof value !== "object");
}

// A type the page’s `<buildawesome-data-map>` defines with a `<template data-type>`: named with a hyphen, as custom elements are
export function isCustomEditableType(type) {
	return typeof type === "string" && /^[a-z][a-z\d]*(-[a-z\d]+)+$/.test(type);
}
const TYPE_ALIASES = { tags: "list" };

const OPTION_KINDS = {
	type: "type",
	label: "string",
	help: "string",
	// The drawer subhead it’s listed under, with the others that name it
	group: "string",
	// What a custom type’s value is saved as when it’s added: `text` (the default), `number` or `boolean`
	valueType: "valueType",
	// What it’s shown with, and edited from, while it has no value: written only once it’s saved changed
	default: "default",
	placeholder: "string",
	required: "boolean",
	// The cascade merges option objects, so `false` can’t replace one: `locked: true` does
	locked: "boolean",
	minLength: "count",
	maxLength: "count",
	pattern: "pattern",
	// A `datetime`’s increment in seconds (`1` edits seconds), or a `number`’s
	step: "step",
	// The key a computed value is edited as, over the automatic choice: `"title": { "source": "title" }`
	source: "selector",
	/* The only values a `text` or `list` can have, picked from a select: text values, `{ id: label }`, or a path in the
	 * page’s data to an object keyed by id, or a list of objects. What’s saved is the id, what’s shown its label
	 */
	choices: "choices",
	// The property of each choice in a list of objects that is its id (`id` by default)
	choiceId: "string",
	// The property of each choice shown for it (its id by default)
	choiceLabel: "string",
};

/**
 * A page’s merged `$editable` as `{ key: { …options } }`, or `null` where none is set (editing is opt-in).
 * The list form (`[title, date]`) names keys; in the object form `false` or `locked: true` leaves a key out.
 */
export function normalizeEditable(value) {
	if (value === undefined || value === null) {
		return null;
	}
	let entries = Array.isArray(value)
		? value.map((key) => [key, true])
		: isPlainObject(value)
			? Object.entries(value)
			: [];
	let editable = {};
	for (let [key, options] of entries) {
		if (typeof key !== "string" || !options || options.locked === true) {
			continue;
		}
		editable[key] = isPlainObject(options) ? { ...options } : {};
		let type = editable[key].type;
		if (TYPE_ALIASES[type]) {
			editable[key].type = TYPE_ALIASES[type];
		}
	}
	return editable;
}

// The keys `locked: true` leaves out of a page’s `$editable`, shown as locked rather than missing
export function getLockedKeys(value) {
	if (!isPlainObject(value)) {
		return [];
	}
	return Object.entries(value)
		.filter(([, options]) => isPlainObject(options) && options.locked === true)
		.map(([key]) => key);
}

// Problems with a `$editable` as written, each `{ key, message }`
export function validateEditableDefinition(value) {
	if (value === undefined || value === null) {
		return [];
	}
	let describe = (key, message) => ({ key, message: `\`${EDITABLE_KEY}.${key}\`: ${message}` });
	if (Array.isArray(value)) {
		return value
			.filter((key) => typeof key !== "string")
			.map((key) => ({
				key: undefined,
				message: `\`${EDITABLE_KEY}\` expects property names, received ${JSON.stringify(key)}.`,
			}));
	}
	if (!isPlainObject(value)) {
		return [
			{
				key: undefined,
				message: `\`${EDITABLE_KEY}\` is a list of property names or an object keyed by them, received ${typeof value}.`,
			},
		];
	}

	let problems = [];
	for (let [key, options] of Object.entries(value)) {
		if (typeof options === "boolean" || options === null) {
			continue;
		}
		if (!isPlainObject(options)) {
			problems.push(
				describe(key, `expected \`true\`, \`false\` or options, received ${typeof options}.`),
			);
			continue;
		}
		for (let [name, option] of Object.entries(options)) {
			let kind = OPTION_KINDS[name];
			let problem;
			if (!kind) {
				problem = `unknown option \`${name}\`.`;
			} else if (
				kind === "type" &&
				!EDITABLE_TYPES.includes(option) &&
				!TYPE_ALIASES[option] &&
				!isCustomEditableType(option)
			) {
				problem = `unknown type ${JSON.stringify(option)}. Expected one of ${EDITABLE_TYPES.join(", ")}, or a custom type named with a hyphen (e.g. \`brand-color\`).`;
			} else if (kind === "default" && !fitsDefault(options, option)) {
				problem = `\`default\` doesn’t fit its type, received ${JSON.stringify(option)}.`;
			} else if (kind === "valueType" && !VALUE_TYPES.includes(option)) {
				problem = `\`valueType\` is one of ${VALUE_TYPES.join(", ")}.`;
			} else if (kind === "string" && typeof option !== "string") {
				problem = `\`${name}\` is text.`;
			} else if (kind === "boolean" && typeof option !== "boolean") {
				problem = `\`${name}\` is \`true\` or \`false\`.`;
			} else if (
				kind === "step" &&
				!(typeof option === "number" && option > 0 && Number.isFinite(option))
			) {
				problem = `\`step\` is a number above 0.`;
			} else if (kind === "count" && !(Number.isInteger(option) && option >= 0)) {
				problem = `\`${name}\` is a whole number, 0 or more.`;
			} else if (
				kind === "choices" &&
				!(
					(Array.isArray(option) && option.every((choice) => typeof choice === "string")) ||
					(typeof option === "string" && option.trim()) ||
					(isPlainObject(option) &&
						Object.values(option).every((label) => typeof label === "string"))
				)
			) {
				problem = `\`choices\` is a list of text values, \`{ id: label }\`, or a path to them in the data (e.g. \`authorsById\`).`;
			} else if (
				kind === "choices" &&
				![undefined, "text", "list"].includes(TYPE_ALIASES[options.type] ?? options.type)
			) {
				problem = `\`choices\` is for a \`text\` or \`list\`.`;
			} else if (kind === "selector" && !(typeof option === "string" && option.trim())) {
				problem = `\`${name}\` is a property name, e.g. \`title\`.`;
			} else if (kind === "pattern") {
				try {
					new RegExp(option);
				} catch (e) {
					problem = `\`pattern\` isn’t a regular expression: ${e.message}`;
				}
			}
			if (problem) {
				problems.push(describe(key, problem));
			}
		}
	}
	return problems;
}

// The names along a selector: `metadata.links[0].url` is `["metadata", "links", "url"]`
export function getEditablePath(selector) {
	let names = [];
	for (let match of String(selector).matchAll(/\[\s*(["'])(.*?)\1\s*\]|\[\d+\]|([^.[\]]+)/g)) {
		if (match[2] !== undefined || match[3] !== undefined) {
			names.push(match[2] ?? match[3]);
		}
	}
	return names;
}

// The `$editable` entry covering a property, its own or its nearest parent’s: `{ key, options, exact }`
export function findEditableEntry(editable, selector) {
	if (!editable) {
		return;
	}
	let names = getEditablePath(selector);
	for (let length = names.length; length > 0; length--) {
		let key = names.slice(0, length).join(".");
		if (Object.hasOwn(editable, key)) {
			return { key, options: editable[key], exact: length === names.length };
		}
	}
}

/* `choices` as `[{ id, label }]`, with a data path resolved against the page’s data: an object keyed by id, or a list of
 * objects whose `choiceId` (`id`) is theirs. Each labeled by its `choiceLabel`, else its id. `undefined` without `choices`
 */
export function resolveChoices(options, data) {
	let { choices, choiceId = "id", choiceLabel } = options || {};
	if (choices === undefined) {
		return;
	}
	if (typeof choices === "string") {
		choices = getEditablePath(choices).reduce((parent, name) => parent?.[name], data);
	}
	let entries = Array.isArray(choices)
		? choices.map((item) => (isPlainObject(item) ? [item[choiceId], item] : [item, item]))
		: isPlainObject(choices)
			? Object.entries(choices)
			: [];
	return entries
		.filter(([id]) => id !== undefined && id !== null)
		.map(([id, item]) => {
			let label = isPlainObject(item) ? (choiceLabel ? item[choiceLabel] : undefined) : item;
			return { id: String(id), label: String(label ?? id) };
		});
}

// Each property’s `choices` resolved against the page’s data, as `resolveChoices` gives them
export function resolveEditableChoices(editable, data) {
	if (!editable) {
		return editable;
	}
	return Object.fromEntries(
		Object.entries(editable).map(([key, options]) => {
			if (options.choices === undefined) {
				return [key, options];
			}
			// Resolved, so what named their properties is done with
			let { choiceId, choiceLabel, ...rest } = options;
			return [key, { ...rest, choices: resolveChoices(options, data) }];
		}),
	);
}
