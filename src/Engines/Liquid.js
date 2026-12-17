import {
	Tokenizer,
	TokenKind,
	LookupType,
	Parser,
	defaultOperators,
	evalToken,
	Liquid as LiquidJs,
} from "liquidjs";
import { TemplatePath } from "@11ty/eleventy-utils";

import TemplateEngine from "./TemplateEngine.js";
import { augmentObject } from "./Util/ContextAugmenter.js";
import { ArgumentHelper } from "../Data/DataSourceLocation.js";
import { DataCascadeManager } from "../Data/DataCascade.js";

export default class Liquid extends TemplateEngine {
	// Legacy argument tokens (number, double/single quoted string, keyword), separated by commas or whitespace.
	static argumentLexer =
		/([0-9]+\.*[0-9]*|"(?:\\["\\]|[^\n"\\])*"|'(?:\\['\\]|[^\n'\\])*'|[a-zA-Z0-9.\-_]+)|[, \t]+/y;

	constructor(name, eleventyConfig) {
		super(name, eleventyConfig);

		this.liquidOptions = this.config.liquid.options || {};

		this.setLibrary(this.config.libraryOverrides.liquid);
	}

	get cacheable() {
		return true;
	}

	setLibrary(override) {
		// warning, the include syntax supported here does not exactly match what Jekyll uses.
		this.liquidLib = override || new LiquidJs(this.getLiquidOptions());
		this.setEngineLib(this.liquidLib, Boolean(this.config.libraryOverrides.liquid));
		this.#trackPartialFiles();

		if (this.config.experimentalFlags?.includes(DataCascadeManager.FLAGS.DATA_LOCATION)) {
			this.#wrapExistingFilters();
		}

		this.addFilters(this.config.liquid.filters);

		// TODO these all go to the same place (addTag), add warnings for overwrites
		this.addCustomTags(this.config.liquid.tags);
		this.addAllShortcodes(this.config.liquid.shortcodes);
		this.addAllPairedShortcodes(this.config.liquid.pairedShortcodes);
	}

	getLiquidOptions() {
		let defaults = {
			root: [this.dirs.includes, this.dirs.input],
			extname: ".liquid",
			strictFilters: true,
			// cache: true,
			jsTruthy: true, // Breaking in v4 #3507
			timezoneOffset: this.config.dateTimeZone?.zone ?? 0, // Match `setDateTimeZone` (or UTC) when parsing dates, breaking in v4 #1905
		};

		// liquidjs falls back to `root` for `{% layout %}` lookups, which would skip a custom layouts directory.
		if (this.dirs.layouts) {
			defaults.layouts = [this.dirs.layouts, ...defaults.root];
		}

		let options = Object.assign(defaults, this.liquidOptions || {});
		// debug("Liquid constructor options: %o", options);

		if (this.config.experimentalFlags?.includes(DataCascadeManager.FLAGS.DATA_LOCATION)) {
			options.outputEscape = Liquid.getDataMapOutputEscape(options.outputEscape);
			options.operators = Liquid.getDataMapOperators(options.operators ?? defaultOperators);
		}

		return options;
	}

	// Built-in filters (and any registered directly on the library) receive real values too
	#wrapExistingFilters() {
		let { filters } = this.liquidLib;
		for (let name in filters) {
			let filter = filters[name];
			if (typeof filter === "function") {
				filters[name] = ArgumentHelper.wrapFilter(filter);
			} else if (typeof filter?.handler === "function") {
				// e.g. `raw`, registered as `{ handler, raw: true }`
				filters[name] = { ...filter, handler: ArgumentHelper.wrapFilter(filter.handler) };
			}
		}
	}

	// Comparisons see real values, e.g. `{% if title == "Home" %}` or `{% if tags contains "news" %}`
	static getDataMapOperators(operators) {
		return Object.fromEntries(
			Object.entries(operators).map(([name, operator]) => [
				name,
				(...args) => operator(...args.map((arg) => ArgumentHelper.unwrap(arg))),
			]),
		);
	}

	/* Liquid prints output with `String(value)`, which yields a located value’s real text. Print its
	 * marker instead. `outputEscape` runs only on `{{ }}` output, so comparisons keep the real value.
	 */
	static getDataMapOutputEscape(outputEscape) {
		/** @this {object} */
		return function (value, ...args) {
			if (ArgumentHelper.hasLocation(value)) {
				return value.toString();
			}
			if (typeof outputEscape === "function") {
				return outputEscape.call(this, value, ...args);
			}
			// The names liquidjs accepts: `escape` or `json`
			if (typeof outputEscape === "string") {
				return this.liquid.filters[outputEscape].call(this, value, ...args);
			}
			return value;
		};
	}

	// Records `include`, `render`, and `layout` files in the dependency graph for incremental builds
	#trackPartialFiles() {
		let lib = this.liquidLib;
		if (typeof lib._parsePartialFile !== "function" || typeof lib._parseLayoutFile !== "function") {
			return;
		}

		let engine = this;
		let track = (lookupType) =>
			function (file, sync, currentFile) {
				let parser = new Parser(this);
				let lookup = parser.loader.lookup;
				parser.loader.lookup = function* (...args) {
					let filepath = yield* lookup.apply(this, args);
					// String templates have no file, so use the engine name (e.g. includes in `renderTemplate`)
					engine.addDependency(currentFile || engine.name, filepath);
					return filepath;
				};
				// A cached parse skips the lookup
				if (parser.cache) {
					return (function* () {
						yield parser.loader.lookup(file, lookupType, sync, currentFile);
						return yield parser.parseFile(file, sync, lookupType, currentFile);
					})();
				}
				return parser.parseFile(file, sync, lookupType, currentFile);
			};

		lib._parsePartialFile = track(LookupType.Partials);
		lib._parseLayoutFile = track(LookupType.Layouts);
	}

	static wrapFilter(name, fn) {
		let callback = ArgumentHelper.wrapFilter(fn);

		/**
		 * @this {object}
		 */
		return function (...args) {
			// Set this.eleventy and this.page
			if (typeof this.context?.get === "function") {
				augmentObject(this, {
					source: this.context,
					getter: (key, context) => context.get([key]),
					dataGetter: (context) => context.getAll(),
					lazy: this.context.strictVariables,
				});
			}

			// We *don’t* wrap this in an EleventyFilterError because Liquid has a better error message with line/column information in the template
			return callback.call(this, ...args);
		};
	}

	// Shortcodes
	static normalizeScope(context) {
		let obj = {};
		if (context) {
			obj.ctx = context; // Full context available on `ctx`

			// Set this.eleventy and this.page
			augmentObject(obj, {
				source: context,
				getter: (key, context) => context.get([key]),
				dataGetter: (context) => context.getAll(),
				lazy: context.strictVariables,
			});
		}

		return obj;
	}

	addCustomTags(tags) {
		for (let name in tags) {
			this.addTag(name, tags[name]);
		}
	}

	addFilters(filters) {
		for (let name in filters) {
			this.addFilter(name, filters[name]);
		}
	}

	addFilter(name, filter) {
		this.liquidLib.registerFilter(name, Liquid.wrapFilter(name, filter));
	}

	addTag(name, tagFn) {
		let tagObj;
		if (typeof tagFn === "function") {
			tagObj = tagFn(this.liquidLib, { evalToken });
		} else {
			throw new Error(
				"Liquid.addTag expects a callback function to be passed in: addTag(name, function(liquidEngine) { return { parse: …, render: … } })",
			);
		}
		this.liquidLib.registerTag(name, tagObj);
	}

	addAllShortcodes(shortcodes) {
		for (let name in shortcodes) {
			this.addShortcode(name, shortcodes[name]);
		}
	}

	addAllPairedShortcodes(shortcodes) {
		for (let name in shortcodes) {
			this.addPairedShortcode(name, shortcodes[name]);
		}
	}

	static parseArguments(str) {
		let argArray = [];
		if (typeof str !== "string") {
			return argArray;
		}

		let lexer = new RegExp(Liquid.argumentLexer);
		while (lexer.lastIndex < str.length) {
			let index = lexer.lastIndex;
			let match = lexer.exec(str);
			if (!match) {
				throw new Error(`Invalid Liquid shortcode argument syntax at col ${index + 1}: ${str}`);
			}
			if (match[1] !== undefined) {
				argArray.push(match[1]);
			}
		}

		return argArray;
	}

	// Reads a `key: value` keyword argument, falling back to a positional value
	static readArgumentBuiltin(tokenizer) {
		let begin = tokenizer.p;
		let hash = tokenizer.readHash();
		if (hash?.value) {
			return hash;
		}
		tokenizer.p = begin;
		return tokenizer.readValue();
	}

	static parseArgumentsBuiltin(args) {
		let tokenizer = new Tokenizer(args);
		let parsedArgs = [];

		let value = Liquid.readArgumentBuiltin(tokenizer);
		while (value) {
			parsedArgs.push(value);
			tokenizer.skipBlank();
			if (tokenizer.peek() === ",") {
				tokenizer.advance();
			}
			value = Liquid.readArgumentBuiltin(tokenizer);
		}
		tokenizer.end();

		return parsedArgs;
	}

	// Keyword arguments are passed as a trailing object marked with a non-enumerable `__keywords` (Nunjucks-compatible)
	static *evalArgumentsBuiltin(tokens, ctx) {
		let args = [];
		let kwargs;
		for (let token of tokens) {
			if (token.kind === TokenKind.Hash) {
				kwargs ??= Object.defineProperty({}, "__keywords", { value: true });
				kwargs[token.name.content] = yield evalToken(token.value, ctx);
			} else {
				args.push(yield evalToken(token, ctx));
			}
		}
		if (kwargs) {
			args.push(kwargs);
		}
		return args;
	}

	// Argument tokens for LiquidJS static analysis (see `parseForSymbols`)
	static *argumentTokens(tag) {
		if (tag.legacyArgs) {
			for (let arg of Liquid.parseArguments(tag.legacyArgs)) {
				yield new Tokenizer(arg).readValue();
			}
		} else if (tag.orderedArgs) {
			for (let token of tag.orderedArgs) {
				yield token.kind === TokenKind.Hash ? token.value : token;
			}
		}
	}

	addShortcode(shortcodeName, shortcodeFn) {
		let _t = this;
		this.addTag(shortcodeName, function (liquidEngine) {
			return {
				parse(tagToken) {
					this.name = tagToken.name;
					if (_t.config.liquid.parameterParsing === "builtin") {
						this.orderedArgs = Liquid.parseArgumentsBuiltin(tagToken.args);
					} else {
						this.legacyArgs = tagToken.args;
					}
					// `registerTag` drops methods other than `parse`/`render` from plain tag objects
					this.arguments = () => Liquid.argumentTokens(this);
				},
				render: function* (ctx) {
					let argArray = [];

					if (this.legacyArgs) {
						let rawArgs = Liquid.parseArguments(this.legacyArgs);
						for (let arg of rawArgs) {
							let b = yield liquidEngine.evalValue(arg, ctx);
							argArray.push(b);
						}
					} else if (this.orderedArgs) {
						argArray = yield* Liquid.evalArgumentsBuiltin(this.orderedArgs, ctx);
					}

					let ret = yield shortcodeFn.call(Liquid.normalizeScope(ctx), ...argArray);
					return ret;
				},
			};
		});
	}

	addPairedShortcode(shortcodeName, shortcodeFn) {
		let _t = this;
		this.addTag(shortcodeName, function (liquidEngine) {
			return {
				parse(tagToken, remainTokens) {
					this.name = tagToken.name;

					if (_t.config.liquid.parameterParsing === "builtin") {
						this.orderedArgs = Liquid.parseArgumentsBuiltin(tagToken.args);
					} else {
						this.legacyArgs = tagToken.args;
					}

					this.templates = [];

					var stream = liquidEngine.parser
						.parseStream(remainTokens)
						.on("template", (tpl) => this.templates.push(tpl))
						.on("tag:end" + shortcodeName, () => stream.stop())
						.on("end", () => {
							throw new Error(`tag ${tagToken.raw} not closed`);
						});

					stream.start();

					// `registerTag` drops methods other than `parse`/`render` from plain tag objects
					this.arguments = () => Liquid.argumentTokens(this);
					// Generator to match the liquidjs `Tag#children` interface, which built-in tags also implement without `yield`.
					// eslint-disable-next-line require-yield
					this.children = function* () {
						return this.templates;
					};
				},
				render: function* (ctx /*, emitter*/) {
					let argArray = [];
					if (this.legacyArgs) {
						let rawArgs = Liquid.parseArguments(this.legacyArgs);
						for (let arg of rawArgs) {
							let b = yield liquidEngine.evalValue(arg, ctx);
							argArray.push(b);
						}
					} else if (this.orderedArgs) {
						argArray = yield* Liquid.evalArgumentsBuiltin(this.orderedArgs, ctx);
					}

					const html = yield liquidEngine.renderer.renderTemplates(this.templates, ctx);

					let ret = yield shortcodeFn.call(Liquid.normalizeScope(ctx), html, ...argArray);

					return ret;
				},
			};
		});
	}

	static PARTIAL_TAGS = new Set(["include", "render"]);

	// e.g. `["collections", "all", 0]` => `collections.all[0]`, nested variables are reported on their own
	static segmentsToPath(segments) {
		let path = "";
		for (let segment of segments) {
			if (typeof segment === "number") {
				path += `[${segment}]`;
			} else if (typeof segment === "string") {
				path += path ? `.${segment}` : segment;
			} else {
				break;
			}
		}
		return path;
	}

	// Returns `undefined` when symbols can’t be known without rendering (partials)
	parseForSymbols(str) {
		if (!str) {
			return [];
		}

		let tokenizer = new Tokenizer(str);
		/** @type {Array} */
		let tokens = tokenizer.readTopLevelTokens();
		if (
			tokens.some((token) => token.kind === TokenKind.Tag && Liquid.PARTIAL_TAGS.has(token.name))
		) {
			return;
		}

		try {
			let paths = this.liquidLib
				.globalVariableSegmentsSync(str, { partials: false })
				.map((segments) => Liquid.segmentsToPath(segments))
				.filter(Boolean);
			return Array.from(new Set(paths));
		} catch {
			// Fall back to output tokens only
		}

		let symbols = tokens
			.filter((token) => token.kind === TokenKind.Output)
			.map((token) => {
				// manually remove filters 😅
				return token.content.split("|").map((entry) => entry.trim())[0];
			});
		return symbols;
	}

	// Don’t return a boolean if permalink is a function (see TemplateContent->renderPermalink)
	/** @returns {boolean|undefined} */
	permalinkNeedsCompilation(str) {
		if (typeof str === "string") {
			return this.needsCompilation(str);
		}
	}

	needsCompilation(str) {
		let options = this.liquidLib.options;

		return (
			str.indexOf(options.tagDelimiterLeft) !== -1 ||
			str.indexOf(options.outputDelimiterLeft) !== -1
		);
	}

	async compile(str, inputPath) {
		let engine = this.liquidLib;
		let liquidOptions = this.liquidOptions;
		let tmplReady = engine.parse(str, inputPath);

		// Required for relative includes
		let options = {};
		if (!inputPath || inputPath === "liquid" || inputPath === "md") {
			// do nothing
		} else {
			options.root = [TemplatePath.getDirFromFilePath(inputPath)];
		}

		return async function (data) {
			let tmpl = await tmplReady;

			options.globals = Object.assign(
				{
					page: data?.page,
					eleventy: data?.eleventy,
					buildawesome: data?.buildawesome,
					collections: data?.collections,
				},
				liquidOptions?.globals,
			);

			return engine.render(tmpl, data, options);
		};
	}
}
