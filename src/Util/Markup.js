// Registered symbol, so that a second copy of this package (e.g. via `npx`) recognizes the same markup
const IS_MARKUP = Symbol.for("buildawesome.html");

export class Markup {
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
