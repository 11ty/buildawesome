import { escapeUTF8 } from "entities/escape";

import { ArgumentHelper } from "../Data/DataSourceLocation.js";

// Registered symbol, so that a second copy of this package (e.g. via `npx`) recognizes the same markup
const IS_MARKUP = Symbol.for("buildawesome.html");

class Markup {
	#value;

	constructor(value) {
		this.#value = value;
	}

	get [IS_MARKUP]() {
		return true;
	}

	toString() {
		return this.#value;
	}
}

export function isMarkup(value) {
	return Boolean(value?.[IS_MARKUP]);
}

function stringify(value, transform) {
	// Data map renders pass wrapped primitives, which are always truthy
	value = ArgumentHelper.unwrap(value);

	// `true` and `0` are printed, e.g. `aria-expanded="${true}"`
	if (value === undefined || value === null || value === false) {
		return "";
	}
	if (Array.isArray(value)) {
		return value.map((entry) => stringify(entry, transform)).join("");
	}
	if (typeof value.then === "function") {
		throw new Error("Promises are not supported in `html` or `raw`, use `await` first.");
	}
	return isMarkup(value) ? value.toString() : transform(String(value));
}

// Tagged template that escapes values, except for nested `html` and `raw()`
export function html(strings, ...values) {
	let result = "";
	for (let [index, str] of strings.entries()) {
		// Tagged templates allow invalid escape sequences, where untagged templates are a syntax error
		if (str === undefined) {
			throw new Error(`Invalid escape sequence in \`html\` template: ${strings.raw[index]}`);
		}
		result += str;
		if (index < values.length) {
			result += stringify(values[index], escapeUTF8);
		}
	}
	return new Markup(result);
}

// Opts trusted markup out of escaping in `html`
export function raw(value) {
	return new Markup(stringify(value, (str) => str));
}
