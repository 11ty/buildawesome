/// <reference path="./UserConfigExtended.ts" preserve="true" />
import { DeepCopy, TemplatePath, isPlainObject } from "@11ty/eleventy-utils";

import { createDebug } from "./Util/DebugLogUtil.js";
import { resolvePlugin } from "./Util/ResolvePlugin.js";
import isAsyncFunction from "./Util/IsAsyncFunction.js";
import objectFilter from "./Util/Objects/ObjectFilter.js";
import EventEmitter from "./Util/AsyncEventEmitter.js";
import Compatibility from "./Util/Compatibility.js";
import BaseError from "./Errors/BaseError.js";
import BenchmarkManager from "./Benchmark/BenchmarkManager.js";
import { augmentFunction } from "./Engines/Util/ContextAugmenter.js";
import { getTimeZoneParser } from "./Util/DateParse.js";
import PathNormalizer from "./Util/PathNormalizer.js";

const debug = createDebug("UserConfig");

// `configureFeatures` keys that are aliases for existing methods
const FEATURE_SETTERS = {
	dynamicPermalinks: "setDynamicPermalinks",
	permalinkCollapseMatchingFolder: "setPermalinkCollapseMatchingFolder",
	layoutResolution: "setLayoutResolution",
	useGitIgnore: "setUseGitIgnore",
	useTemplateCache: "setUseTemplateCache",
	watchJavaScriptDependencies: "setWatchJavaScriptDependencies",
	skipUnchangedWrites: "setSkipUnchangedWrites",
	freezeReservedData: "setFreezeReservedData",
	freezeGlobalData: "setFreezeGlobalData",
	quietMode: "setQuietMode",
	dataDeepMerge: "setDataDeepMerge",
	serverPassthroughCopyBehavior: "setServerPassthroughCopyBehavior",
	liquidParameterParsing: "setLiquidParameterParsing",
};

class UserConfigError extends BaseError {
	// TypeScript slop
	constructor(message, originalError) {
		super(message, originalError);
	}
}

// Accepts `import.meta.resolve()` results as passthrough copy sources
function normalizePassthroughInput(inputPath) {
	if (inputPath instanceof URL) {
		if (inputPath.protocol !== "file:") {
			throw new Error(
				`\`addPassthroughCopy\` only accepts \`URL\` instances that use the \`file:\` protocol. Received: ${inputPath.href}`,
			);
		}
		inputPath = inputPath.href;
	}

	if (typeof inputPath === "string" && inputPath.startsWith("file://")) {
		return PathNormalizer.fullNormalization(inputPath);
	}
	return inputPath;
}

/**
 * Eleventy’s user-land Configuration API
 * @module 11ty/eleventy/UserConfig
 */
export default class UserConfig {
	/** @type {boolean} */
	#pluginExecution = false;
	/** @type {boolean} */
	#quietModeLocked = false;
	/** @type {number} */
	#uniqueId = Math.random();
	/** @type {number} */
	#concurrency;
	// Nested addPlugin calls execute immediately and never land in `this.plugins`.
	/** @type {Set<string>} */
	#executedPluginNames;
	/** @type {Array<string>} */
	#experimentalFlags;

	// Set by TemplateConfig, kept across `reset()`
	/** @type {Record<string, any>} */
	directories = {};
	/** @type {any} */
	logger;
	/** @type {string|undefined} */
	dir;
	/** @type {string|undefined} */
	pathPrefix;
	/** @type {((filePath: string) => boolean)|undefined} */
	exists;

	// Assigned in `reset()`
	/** @type {string|undefined} */
	markdownTemplateEngine;
	/** @type {string|undefined} */
	htmlTemplateEngine;
	/** @type {EventEmitter} */
	events;
	/** @type {BenchmarkManager} */
	benchmarkManager;
	/** @type {Record<string, any>} */
	benchmarks;
	/** @type {Record<string, any>} */
	directoryAssignments;
	/** @type {string|undefined} */
	directoriesRelativeTo;
	/** @type {Record<string, any>} */
	collections;
	/** @type {Record<string, any>} */
	collectionOptions;
	/** @type {Record<string, any>} */
	precompiledCollections;
	/** @type {Record<string, boolean>} */
	features;
	/** @type {any} */
	templateFormats;
	/** @type {Array<any>} */
	templateFormatsAdded;
	/** @type {Record<string, any>} */
	universal;
	/** @type {Record<string, any>} */
	liquid;
	/** @type {Record<string, any>} */
	nunjucks;
	/** @type {Record<string, any>} */
	javascript;
	/** @type {any} */
	markdownHighlighter;
	/** @type {Record<string, any>} */
	libraryOverrides;
	/** @type {Record<string, any>} */
	passthroughCopies;
	/** @type {Set<any>} */
	passthroughCopiesHtmlRelative;
	/** @type {Record<string, any>} */
	passthroughCopyOptions;
	/** @type {Record<string, any>} */
	layoutAliases;
	/** @type {boolean} */
	layoutResolution;
	/** @type {Record<string, any>} */
	linters;
	/** @type {Record<string, any>} */
	transforms;
	/** @type {Record<string, any>} */
	preprocessors;
	/** @type {string} */
	activeNamespace;
	/** @type {boolean} */
	dynamicPermalinks;
	/** @type {boolean} */
	permalinkCollapseMatchingFolder;
	/** @type {boolean} */
	useGitIgnore;
	/** @type {Set<string>} */
	ignores;
	/** @type {Set<string>} */
	watchIgnores;
	/** @type {Set<any>} */
	extensionMap;
	/** @type {Record<string, any>} */
	extensionMapClasses;
	/** @type {Record<string, any>} */
	extensionConflictMap;
	/** @type {boolean} */
	watchJavaScriptDependencies;
	/** @type {Array<any>} */
	additionalWatchTargets;
	/** @type {Set<any>} */
	watchTargetsConfigReset;
	/** @type {Record<string, any>} */
	serverOptions;
	/** @type {Record<string, any>} */
	globalData;
	/** @type {Record<string, any>} */
	chokidarConfig;
	/** @type {number} */
	watchThrottleWaitTime;
	/** @type {Map<string, any>} */
	dataExtensions;
	/** @type {boolean} */
	quietMode;
	/** @type {Array<any>} */
	plugins;
	/** @type {boolean} */
	useTemplateCache;
	/** @type {Set<any>} */
	dataFilterSelectors;
	/** @type {Record<string, any>} */
	libraryAmendments;
	/** @type {string} */
	serverPassthroughCopyBehavior;
	/** @type {boolean} */
	skipUnchangedWrites;
	/** @type {Array<Function>} */
	urlTransforms;
	/** @type {any} */
	dataFileSuffixesOverride;
	/** @type {any} */
	dataFileDirBaseNameOverride;
	/** @type {{template?: Array<string>, directory?: Array<string>} | undefined} */
	dataFileNames;
	/** @type {Record<string, any>} */
	frontMatterParsingOptions;
	/** @type {Record<string, any>} */
	virtualTemplates;
	/** @type {boolean} */
	freezeReservedData;
	/** @type {boolean} */
	freezeGlobalData;
	/** @type {Set<Function>} */
	customDateParsingCallbacks;
	/** @type {{ zone: any, toDate(wallDate: any): any } | undefined} */
	dateTimeZone;
	/** @type {Record<string, any>} */
	errorReporting;

	constructor() {
		this.reset();
	}

	// Internally used in TemplateContent for cache keys
	_getUniqueId() {
		return this.#uniqueId;
	}

	reset() {
		debug("Resetting EleventyConfig to initial values.");

		this.events = new EventEmitter();
		this.events.setMaxListeners(25); // defaults to 10

		this.benchmarkManager = new BenchmarkManager();

		this.benchmarks = {
			config: this.benchmarkManager.get("Configuration"),
			aggregate: this.benchmarkManager.get("Aggregate"),
		};

		this.directoryAssignments = {};
		this.directoriesRelativeTo = undefined;
		this.collections = {};
		this.collectionOptions = {};
		this.precompiledCollections = {};
		this.features = { collections: true };
		this.templateFormats = undefined;
		this.markdownTemplateEngine = undefined;
		this.htmlTemplateEngine = undefined;
		this.templateFormatsAdded = [];

		this.universal = {
			filters: {},
			shortcodes: {},
			pairedShortcodes: {},
		};

		this.liquid = {
			options: {},
			tags: {},
			filters: {},
			shortcodes: {},
			pairedShortcodes: {},
			parameterParsing: "builtin", // or legacy (Breaking: default swapped in v4.0.0)
		};

		this.nunjucks = {
			// `dev: true` gives us better error messaging
			environmentOptions: { dev: true },
			precompiledTemplates: {},
			loaders: [],
			filters: {},
			asyncFilters: {},
			tags: {},
			globals: {},
			shortcodes: {},
			pairedShortcodes: {},
			asyncShortcodes: {},
			asyncPairedShortcodes: {},
		};

		this.javascript = {
			functions: {},
			filters: {},
			shortcodes: {},
			pairedShortcodes: {},
		};

		this.markdownHighlighter = null;

		this.libraryOverrides = {};

		this.passthroughCopies = {};
		this.passthroughCopiesHtmlRelative = new Set();
		this.passthroughCopyOptions = {};

		this.layoutAliases = {};
		this.layoutResolution = true; // extension-less layout files

		this.linters = {};
		this.transforms = {};
		this.preprocessors = {};

		this.activeNamespace = "";
		this.dynamicPermalinks = true;
		this.permalinkCollapseMatchingFolder = false;

		this.useGitIgnore = true;

		let defaultIgnores = new Set();
		defaultIgnores.add("**/node_modules/**");
		defaultIgnores.add(".git/**"); // TODO `**/.git/**`
		this.ignores = new Set(defaultIgnores);
		this.watchIgnores = new Set(defaultIgnores);

		this.extensionMap = new Set();
		this.extensionMapClasses = {};
		this.extensionConflictMap = {};
		this.watchJavaScriptDependencies = true;
		this.additionalWatchTargets = [];
		this.watchTargetsConfigReset = new Set();
		this.serverOptions = {};
		this.globalData = {};
		this.chokidarConfig = {};
		this.watchThrottleWaitTime = 100; //ms

		// using Map to preserve insertion order
		this.dataExtensions = new Map();

		this.quietMode = false;

		this.plugins = [];
		this.#executedPluginNames = new Set();

		this.useTemplateCache = true;
		this.dataFilterSelectors = new Set();

		this.libraryAmendments = {};
		this.serverPassthroughCopyBehavior = "copy"; // or "passthrough"
		this.skipUnchangedWrites = true;
		this.urlTransforms = [];

		// Defaults in `defaultConfig.js`
		this.dataFileSuffixesOverride = false;
		this.dataFileDirBaseNameOverride = false;
		this.dataFileNames = undefined;

		// Moved into TemplateContent->getFrontMatterParsingOptions
		this.frontMatterParsingOptions = {};

		this.virtualTemplates = {};
		this.freezeReservedData = true;
		this.freezeGlobalData = true;
		this.customDateParsingCallbacks = new Set();
		this.dateTimeZone = undefined;

		this.errorReporting = {};

		this.#concurrency = 4;
		this.#experimentalFlags = [];
	}

	// compatibleRange is optional in 2.0.0-beta.2
	versionCheck(compatibleRange) {
		let compat = new Compatibility(compatibleRange);

		if (!compat.isCompatible()) {
			throw new UserConfigError(compat.getErrorMessage());
		}
	}

	/*
	 * Events
	 */

	// Duplicate event bindings are avoided with the `reset` method above.
	// A new EventEmitter instance is created when the config is reset.
	on(eventName, callback) {
		return this.events.on(eventName, callback);
	}

	once(eventName, callback) {
		return this.events.once(eventName, callback);
	}

	emit(eventName, ...args) {
		return this.events.emit(eventName, ...args);
	}

	setEventEmitterMode(mode) {
		this.events.setHandlerMode(mode);
	}

	/*
	 * Universal getters
	 */
	getFilter(name) {
		// JavaScript functions are included here for backwards compatibility https://github.com/11ty/eleventy/issues/3365
		return this.universal.filters[name] || this.javascript.functions[name];
	}

	getFilters(options = {}) {
		if (options.type) {
			return objectFilter(
				this.universal.filters,
				(entry) => entry.__eleventyInternal?.type === options.type,
			);
		}

		return this.universal.filters;
	}

	getShortcode(name) {
		return this.universal.shortcodes[name];
	}

	getShortcodes(options = {}) {
		if (options.type) {
			return objectFilter(
				this.universal.shortcodes,
				(entry) => entry.__eleventyInternal?.type === options.type,
			);
		}

		return this.universal.shortcodes;
	}

	getPairedShortcode(name) {
		return this.universal.pairedShortcodes[name];
	}

	getPairedShortcodes(options = {}) {
		if (options.type) {
			return objectFilter(
				this.universal.pairedShortcodes,
				(entry) => entry.__eleventyInternal?.type === options.type,
			);
		}
		return this.universal.pairedShortcodes;
	}

	/*
	 * Private utilities
	 */
	#add(target, originalName, callback, options) {
		let { description, functionName } = options;

		if (typeof callback !== "function") {
			throw new Error(`Invalid definition for "${originalName}" ${description}.`);
		}

		let name = this.getNamespacedName(originalName);

		if (target[name]) {
			debug(
				`Warning, overwriting previous ${description} "%o" via \`%o(%o)\``,
				name,
				functionName,
				originalName,
			);
		} else {
			debug(`Adding new ${description} "%o" via \`%o(%o)\``, name, functionName, originalName);
		}

		target[name] = this.#decorateCallback(`"${name}" ${description}`, callback);
	}

	#decorateCallback(type, callback) {
		return this.benchmarks.config.add(type, callback);
	}

	/*
	 * Markdown
	 */

	// Don’t use this, projects should use `amendLibrary` as documented here:
	// https://www.11ty.dev/docs/languages/markdown/#optional-amend-the-library-instance
	// Warning: this is in use by the Syntax Highlighting plugin (as of v5.0.2)
	addMarkdownHighlighter(highlightFn) {
		this.markdownHighlighter = highlightFn;
	}

	setMarkdownTemplateEngine(engineName) {
		this.markdownTemplateEngine = engineName;
	}

	setHtmlTemplateEngine(engineName) {
		this.htmlTemplateEngine = engineName;
	}

	/*
	 * Filters
	 */

	addLiquidFilter(name, callback) {
		this.#add(this.liquid.filters, name, callback, {
			description: "Liquid Filter",
			functionName: "addLiquidFilter",
		});
	}

	addNunjucksAsyncFilter(name, callback) {
		this.#add(this.nunjucks.asyncFilters, name, callback, {
			description: "Nunjucks Filter",
			functionName: "addNunjucksAsyncFilter",
		});
	}

	// Support the nunjucks style syntax for asynchronous filter add
	addNunjucksFilter(name, callback, isAsync = false) {
		if (isAsync) {
			// namespacing happens downstream
			this.addNunjucksAsyncFilter(name, callback);
		} else {
			this.#add(this.nunjucks.filters, name, callback, {
				description: "Nunjucks Filter",
				functionName: "addNunjucksFilter",
			});
		}
	}

	addJavaScriptFilter(name, callback) {
		this.#add(this.javascript.filters, name, callback, {
			description: "JavaScript Filter",
			functionName: "addJavaScriptFilter",
		});

		// Backwards compat for a time before `addJavaScriptFilter` existed.
		this.addJavaScriptFunction(name, callback);
	}

	addFilter(name, callback) {
		// This method *requires* `async function` and will not work with `function` that returns a promise
		if (isAsyncFunction(callback)) {
			this.addAsyncFilter(name, callback);
			return;
		}

		// namespacing happens downstream
		this.#add(this.universal.filters, name, callback, {
			description: "Universal Filter",
			functionName: "addFilter",
		});

		this.addLiquidFilter(name, callback);
		this.addJavaScriptFilter(name, callback);
		this.addNunjucksFilter(
			name,
			/** @this {any} */
			function (...args) {
				// Note that `callback` is already a function as the `#add` method throws an error if not.
				let ret = callback.call(this, ...args);
				if (ret instanceof Promise) {
					throw new Error(
						`Nunjucks *is* async-friendly with \`addFilter("${name}", async function() {})\` but you need to supply an \`async function\`. You returned a promise from \`addFilter("${name}", function() {})\`. Alternatively, use the \`addAsyncFilter("${name}")\` configuration API method.`,
					);
				}
				return ret;
			},
		);
	}

	// Liquid, Nunjucks, and JS only
	addAsyncFilter(name, callback) {
		// namespacing happens downstream
		this.#add(this.universal.filters, name, callback, {
			description: "Universal Filter",
			functionName: "addAsyncFilter",
		});

		this.addLiquidFilter(name, callback);
		this.addJavaScriptFilter(name, callback);
		this.addNunjucksAsyncFilter(
			name,
			/** @this {any} */
			async function (...args) {
				let cb = args.pop();
				let ret;
				try {
					// Note that `callback` is already a function as the `#add` method throws an error if not.
					ret = await callback.call(this, ...args);
				} catch (e) {
					// Nunjucks waits for the callback forever if it isn’t called
					cb(e);
					return;
				}
				cb(null, ret);
			},
		);
	}

	/*
	 * Shortcodes
	 */

	addShortcode(name, callback) {
		// This method *requires* `async function` and will not work with `function` that returns a promise
		if (isAsyncFunction(callback)) {
			this.addAsyncShortcode(name, callback);
			return;
		}

		this.#add(this.universal.shortcodes, name, callback, {
			description: "Universal Shortcode",
			functionName: "addShortcode",
		});

		this.addLiquidShortcode(name, callback);
		this.addJavaScriptShortcode(name, callback);
		this.addNunjucksShortcode(name, callback);
	}

	addAsyncShortcode(name, callback) {
		this.#add(this.universal.shortcodes, name, callback, {
			description: "Universal Shortcode",
			functionName: "addAsyncShortcode",
		});

		// Related: #498
		this.addNunjucksAsyncShortcode(name, callback);
		this.addLiquidShortcode(name, callback);
		this.addJavaScriptShortcode(name, callback);
	}

	addNunjucksAsyncShortcode(name, callback) {
		this.#add(this.nunjucks.asyncShortcodes, name, callback, {
			description: "Nunjucks Async Shortcode",
			functionName: "addNunjucksAsyncShortcode",
		});
	}

	addNunjucksShortcode(name, callback, isAsync = false) {
		if (isAsync) {
			this.addNunjucksAsyncShortcode(name, callback);
		} else {
			this.#add(this.nunjucks.shortcodes, name, callback, {
				description: "Nunjucks Shortcode",
				functionName: "addNunjucksShortcode",
			});
		}
	}

	addLiquidShortcode(name, callback) {
		this.#add(this.liquid.shortcodes, name, callback, {
			description: "Liquid Shortcode",
			functionName: "addLiquidShortcode",
		});
	}

	addPairedShortcode(name, callback) {
		// This method *requires* `async function` and will not work with `function` that returns a promise
		if (isAsyncFunction(callback)) {
			this.addPairedAsyncShortcode(name, callback);
			return;
		}

		this.#add(this.universal.pairedShortcodes, name, callback, {
			description: "Universal Paired Shortcode",
			functionName: "addPairedShortcode",
		});

		this.addPairedNunjucksShortcode(name, callback);
		this.addPairedLiquidShortcode(name, callback);
		this.addPairedJavaScriptShortcode(name, callback);
	}

	// Related: #498
	addPairedAsyncShortcode(name, callback) {
		this.#add(this.universal.pairedShortcodes, name, callback, {
			description: "Universal Paired Async Shortcode",
			functionName: "addPairedAsyncShortcode",
		});

		this.addPairedNunjucksAsyncShortcode(name, callback);
		this.addPairedLiquidShortcode(name, callback);
		this.addPairedJavaScriptShortcode(name, callback);
	}

	addPairedNunjucksAsyncShortcode(name, callback) {
		this.#add(this.nunjucks.asyncPairedShortcodes, name, callback, {
			description: "Nunjucks Async Paired Shortcode",
			functionName: "addPairedNunjucksAsyncShortcode",
		});
	}

	addPairedNunjucksShortcode(name, callback, isAsync = false) {
		if (isAsync) {
			this.addPairedNunjucksAsyncShortcode(name, callback);
		} else {
			this.#add(this.nunjucks.pairedShortcodes, name, callback, {
				description: "Nunjucks Paired Shortcode",
				functionName: "addPairedNunjucksShortcode",
			});
		}
	}

	addPairedLiquidShortcode(name, callback) {
		this.#add(this.liquid.pairedShortcodes, name, callback, {
			description: "Liquid Paired Shortcode",
			functionName: "addPairedLiquidShortcode",
		});
	}

	addJavaScriptShortcode(name, callback) {
		this.#add(this.javascript.shortcodes, name, callback, {
			description: "JavaScript Shortcode",
			functionName: "addJavaScriptShortcode",
		});

		// Backwards compat for a time before `addJavaScriptShortcode` existed.
		this.addJavaScriptFunction(name, callback);
	}

	addPairedJavaScriptShortcode(name, callback) {
		this.#add(this.javascript.pairedShortcodes, name, callback, {
			description: "JavaScript Paired Shortcode",
			functionName: "addPairedJavaScriptShortcode",
		});

		// Backwards compat for a time before `addJavaScriptShortcode` existed.
		this.addJavaScriptFunction(name, callback);
	}

	// Both Filters and shortcodes feed into this
	addJavaScriptFunction(name, callback) {
		this.#add(this.javascript.functions, name, callback, {
			description: "JavaScript Function",
			functionName: "addJavaScriptFunction",
		});
	}

	/*
	 * Custom Tags
	 */

	// tagCallback: function(liquidEngine) { return { parse: …, render: … }} };
	addLiquidTag(name, tagFn) {
		if (typeof tagFn !== "function") {
			throw new UserConfigError(
				`EleventyConfig.addLiquidTag expects a callback function to be passed in for ${name}: addLiquidTag(name, function(liquidEngine) { return { parse: …, render: … } })`,
			);
		}

		this.#add(this.liquid.tags, name, tagFn, {
			description: "Liquid Custom Tag",
			functionName: "addLiquidTag",
		});
	}

	addNunjucksTag(name, tagFn) {
		if (typeof tagFn !== "function") {
			throw new UserConfigError(
				`EleventyConfig.addNunjucksTag expects a callback function to be passed in for ${name}: addNunjucksTag(name, function(nunjucksEngine) {})`,
			);
		}

		this.#add(this.nunjucks.tags, name, tagFn, {
			description: "Nunjucks Custom Tag",
			functionName: "addNunjucksTag",
		});
	}

	/*
	 * Plugins
	 */

	// Internal method
	_enablePluginExecution() {
		this.#pluginExecution = true;
	}

	// Internal method
	_disablePluginExecution() {
		this.#pluginExecution = false;
	}

	/* Config is executed in two stages and plugins are the second stage—are we in the plugins stage? */
	isPluginExecution() {
		return this.#pluginExecution;
	}

	/**
	 * @typedef {object} PluginObject
	 * @property {Function} [configFunction]
	 * @property {string} [eleventyPackage]
	 * @property {object} [eleventyPluginOptions={}]
	 * @property {boolean} [eleventyPluginOptions.unique]
	 */

	/** @typedef {Function & PluginObject | Promise<Function> & PluginObject | PluginObject} PluginDefinition */

	/**
	 * addPlugin: async friendly in 3.0
	 *
	 * @param {PluginDefinition} plugin
	 */
	addPlugin(plugin, options = {}) {
		// First addPlugin of a unique plugin wins
		if (plugin?.eleventyPluginOptions?.unique && this.hasPlugin(plugin)) {
			debug("Skipping duplicate unique addPlugin for %o", this._getPluginName(plugin));
			return;
		}

		if (this.isPluginExecution() || options?.immediate) {
			// this might return a promise
			return this._executePlugin(plugin, options);
		} else {
			this.plugins.push({
				plugin,
				options,
				pluginNamespace: this.activeNamespace,
			});
		}
	}

	/** @param {string} name */
	resolvePlugin(name) {
		return resolvePlugin(name);
	}

	/** @param {string|PluginDefinition} plugin */
	hasPlugin(plugin) {
		let pluginName;
		if (typeof plugin === "string") {
			pluginName = plugin;
		} else {
			pluginName = this._getPluginName(plugin);
		}

		return (
			this.#executedPluginNames.has(pluginName) ||
			this.plugins.some((entry) => this._getPluginName(entry.plugin) === pluginName)
		);
	}

	addNunjucksLoader(options) {
		if (!isPlainObject(options)) {
			throw new Error("addNunjucksLoader expects an object literal argument.");
		}
		this.nunjucks.loaders.push(options);
	}

	// Using Function.name https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Function/name#examples
	/** @param {PluginDefinition} plugin */
	_getPluginName(plugin) {
		if (plugin?.eleventyPackage) {
			return plugin.eleventyPackage;
		}
		if (typeof plugin === "function") {
			return plugin.name;
		}
		if (plugin?.configFunction && typeof plugin.configFunction === "function") {
			return plugin.configFunction.name;
		}
	}

	// Starting in 3.0 the plugin callback might be asynchronous!
	_executePlugin(plugin, options) {
		let name = this._getPluginName(plugin);
		let ret;
		debug(`Adding %o plugin`, name || "anonymous");
		if (name) {
			this.#executedPluginNames.add(name);
		}
		let pluginBenchmark = this.benchmarks.aggregate.get("Configuration addPlugin");

		if (typeof plugin === "function") {
			pluginBenchmark.before();
			this.benchmarks.config;
			let configFunction = plugin;
			ret = configFunction(this, options);
			pluginBenchmark.after();
		} else if (plugin?.configFunction) {
			pluginBenchmark.before();

			if (options && typeof options.init === "function") {
				// init is not yet async-friendly but it’s also barely used
				options.init.call(this, plugin.initArguments || {});
			}

			ret = plugin.configFunction(this, options);
			pluginBenchmark.after();
		} else {
			throw new UserConfigError(
				"Invalid eleventyConfig.addPlugin() signature. Should be a function or a valid Eleventy plugin object.",
			);
		}
		return ret;
	}

	/** @param {string} name */
	getNamespacedName(name) {
		return this.activeNamespace + name;
	}

	async namespace(pluginNamespace, callback) {
		let validNamespace = pluginNamespace && typeof pluginNamespace === "string";
		if (validNamespace) {
			this.activeNamespace = pluginNamespace || "";
		}

		await callback(this);

		if (validNamespace) {
			this.activeNamespace = "";
		}
	}

	/**
	 * Adds a path to a file or directory to the list of pass-through copies
	 * which are copied as-is to the output.
	 *
	 * @param {string|object} fileOrDir The path to the file or directory that should
	 * be copied. OR an object where the key is the input glob and the property is the output directory
	 * @param {Record<string, any>} copyOptions options for recursive-copy.
	 * see https://www.npmjs.com/package/recursive-copy#arguments
	 * default options are defined in TemplatePassthrough copyOptionsDefault
	 * @returns {any} a reference to the `EleventyConfig` object.
	 */
	addPassthroughCopy(fileOrDir, copyOptions = {}) {
		if (Array.isArray(fileOrDir)) {
			fileOrDir = fileOrDir.map((entry) => normalizePassthroughInput(entry));
		} else if (typeof fileOrDir === "string" || fileOrDir instanceof URL) {
			fileOrDir = normalizePassthroughInput(fileOrDir);
		}

		if (copyOptions.mode) {
			if (copyOptions.mode !== "html-relative") {
				throw new Error(
					"Invalid `mode` option for `addPassthroughCopy`. Received: '" + copyOptions.mode + "'",
				);
			}
			if (isPlainObject(fileOrDir)) {
				throw new Error(
					"mode: 'html-relative' does not yet support passthrough copy objects (input -> output mapping). Use a string glob or an Array of string globs.",
				);
			}

			this.passthroughCopiesHtmlRelative?.add({
				match: fileOrDir,
				...copyOptions,
			});
		} else if (typeof fileOrDir === "string") {
			this.passthroughCopies[fileOrDir] = { outputPath: true, copyOptions };
		} else if (Array.isArray(fileOrDir)) {
			for (let inputPath of fileOrDir) {
				this.passthroughCopies[inputPath] = { outputPath: true, copyOptions };
			}
		} else {
			for (let [inputPath, outputPath] of Object.entries(fileOrDir)) {
				this.passthroughCopies[normalizePassthroughInput(inputPath)] = { outputPath, copyOptions };
			}
		}

		return this;
	}

	// Default options for every `addPassthroughCopy()` call (per-call options win)
	setPassthroughCopyOptions(copyOptions = {}) {
		if (!isPlainObject(copyOptions)) {
			throw new Error("`setPassthroughCopyOptions` expects an object of options.");
		}
		if (copyOptions.mode) {
			throw new Error(
				"`mode` is not supported in `setPassthroughCopyOptions`, use `addPassthroughCopy` instead.",
			);
		}

		this.passthroughCopyOptions = copyOptions;
		return this;
	}

	/*
	 * Template Formats
	 */
	setTemplateFormats(templateFormats) {
		this.templateFormats = templateFormats;
	}

	// additive, usually for plugins
	addTemplateFormats(templateFormats) {
		this.templateFormatsAdded.push(templateFormats);
	}

	/*
	 * Library Overrides and Options
	 */
	setLibrary(engineName, libraryInstance) {
		if (engineName === "liquid" && Object.keys(this.liquid.options).length) {
			debug(
				"WARNING: using `eleventyConfig.setLibrary` will override any configuration set using `.setLiquidOptions` via the config API. You’ll need to pass these options to the library yourself.",
			);
		} else if (engineName === "njk" && Object.keys(this.nunjucks.environmentOptions).length) {
			debug(
				"WARNING: using `eleventyConfig.setLibrary` will override any configuration set using `.setNunjucksEnvironmentOptions` via the config API. You’ll need to pass these options to the library yourself.",
			);
		}

		this.libraryOverrides[engineName.toLowerCase()] = libraryInstance;
	}

	/* These callbacks run on both libraryOverrides and default library instances */
	amendLibrary(engineName, callback) {
		let name = engineName.toLowerCase();
		if (!this.libraryAmendments[name]) {
			this.libraryAmendments[name] = [];
		}

		this.libraryAmendments[name].push(callback);
	}

	setLiquidOptions(options) {
		this.liquid.options = options;
	}

	setLiquidParameterParsing(behavior) {
		if (behavior !== "legacy" && behavior !== "builtin") {
			throw new Error(
				`Invalid argument passed to \`setLiquidParameterParsing\`. Expected one of "legacy" or "builtin".`,
			);
		}
		this.liquid.parameterParsing = behavior;
	}

	setNunjucksEnvironmentOptions(options) {
		this.nunjucks.environmentOptions = options;
	}

	setNunjucksPrecompiledTemplates(templates) {
		this.nunjucks.precompiledTemplates = templates;
	}

	setDynamicPermalinks(enabled) {
		this.dynamicPermalinks = !!enabled;
	}

	// `true` restores the pre-v4 default of writing `dir/dir.md` to `dir/index.html`
	setPermalinkCollapseMatchingFolder(enabled) {
		this.permalinkCollapseMatchingFolder = !!enabled;
	}

	setUseGitIgnore(enabled) {
		this.useGitIgnore = !!enabled;
	}

	addWatchTarget(additionalWatchTargets, options = {}) {
		// Reset the config when the target path changes
		if (options.resetConfig) {
			let targets = Array.isArray(additionalWatchTargets)
				? additionalWatchTargets
				: [additionalWatchTargets];
			for (let target of targets) {
				this.watchTargetsConfigReset.add(target);
			}
		}

		this.additionalWatchTargets.push(additionalWatchTargets);
	}

	setWatchJavaScriptDependencies(watchEnabled) {
		this.watchJavaScriptDependencies = !!watchEnabled;
	}

	setServerOptions(options = {}, override = false) {
		if (override) {
			this.serverOptions = options;
		} else {
			this.serverOptions = DeepCopy(this.serverOptions, options);
		}
	}

	setChokidarConfig(options = {}) {
		this.chokidarConfig = options;
	}

	setWatchThrottleWaitTime(time = 0) {
		this.watchThrottleWaitTime = time;
	}

	// 3.0 change: this does a top level merge instead of reset.
	setFrontMatterParsingOptions(options = {}) {
		DeepCopy(this.frontMatterParsingOptions, options);
	}

	/* Internal method for CLI --quiet */
	_setQuietModeOverride(quietMode) {
		this.setQuietMode(quietMode);
		this.#quietModeLocked = true;
	}

	setQuietMode(quietMode) {
		if (this.#quietModeLocked) {
			debug(
				"Attempt to `setQuietMode(%o)` ignored, --quiet command line argument override in place.",
				!!quietMode,
			);
			// override via CLI takes precedence
			return;
		}

		this.quietMode = !!quietMode;
	}

	addEngine(fileExtension, classInstance) {
		if (Object.getPrototypeOf(classInstance).name !== "TemplateEngine") {
			throw new Error(
				`Instance of TemplateEngine expected. Received: ${Object.getPrototypeOf(classInstance).name} If you’re trying to create a custom template engine, please use the eleventyConfig.addExtension API.`,
			);
		}

		// TODO check for conflicts
		this.extensionMapClasses[fileExtension] = classInstance;
	}

	addExtension(fileExtension, options = {}) {
		let extensions;

		// Array support 2.0.0-canary.19+
		if (Array.isArray(fileExtension)) {
			extensions = fileExtension;
		} else {
			// Comma separated support 4.0.0-alpha.7+
			extensions = (fileExtension || "").split(",");
		}

		for (let rawExtension of extensions) {
			let extension = rawExtension.trim().toLowerCase();

			if (this.extensionConflictMap[extension]) {
				throw new Error(
					`An attempt was made to override the "${extension}" template syntax twice (via the \`addExtension\` configuration API). A maximum of one override is currently supported.`,
				);
			}
			this.extensionConflictMap[extension] = true;

			/** @type {Record<string, any>} */
			let extensionOptions = Object.assign(
				{
					// Might be overridden for aliasing in options.key
					key: extension,
					extension: extension,
				},
				options,
			);

			// File extensions are matched case-insensitively (#4224)
			extensionOptions.key = String(extensionOptions.key ?? extension).toLowerCase();
			extensionOptions.extension = String(extensionOptions.extension ?? extension).toLowerCase();

			if (extensionOptions.key !== extensionOptions.extension) {
				extensionOptions.aliasKey = extensionOptions.extension;
			}

			this.extensionMap.add(extensionOptions);
		}
	}

	addDataExtension(extensionList, parser) {
		let options = {};
		// second argument is an object with a `parser` callback
		if (typeof parser !== "function") {
			if (!("parser" in parser)) {
				throw new Error(
					"Expected `parser` property in second argument object to `eleventyConfig.addDataExtension`",
				);
			}

			options = parser;
			parser = options.parser;
		}

		let extensions = extensionList.split(",").map((s) => s.trim().toLowerCase());
		for (let extension of extensions) {
			this.dataExtensions.set(extension, {
				extension,
				parser,
				options,
			});
		}
	}

	setUseTemplateCache(bypass) {
		this.useTemplateCache = !!bypass;
	}

	setPrecompiledCollections(collections) {
		this.precompiledCollections = collections;
	}

	/**
	 * @param {object} features
	 * @param {boolean} [features.collections=true] `false` skips all collections work, reading `collections` then throws
	 * @param {boolean} [features.dynamicPermalinks]
	 * @param {boolean} [features.permalinkCollapseMatchingFolder]
	 * @param {boolean} [features.layoutResolution]
	 * @param {boolean} [features.useGitIgnore]
	 * @param {boolean} [features.useTemplateCache]
	 * @param {boolean} [features.watchJavaScriptDependencies]
	 * @param {boolean} [features.skipUnchangedWrites]
	 * @param {boolean} [features.freezeReservedData]
	 * @param {boolean} [features.freezeGlobalData]
	 * @param {boolean} [features.quietMode]
	 * @param {boolean} [features.dataDeepMerge]
	 * @param {string} [features.serverPassthroughCopyBehavior]
	 * @param {string} [features.liquidParameterParsing]
	 */
	configureFeatures(features = {}) {
		for (let [name, value] of Object.entries(features)) {
			if (Object.hasOwn(FEATURE_SETTERS, name)) {
				this[FEATURE_SETTERS[name]](value);
				continue;
			}
			if (!Object.hasOwn(this.features, name)) {
				throw new UserConfigError(
					`Unknown feature in \`configureFeatures\`: ${name}. Expected one of: ${[...Object.keys(this.features), ...Object.keys(FEATURE_SETTERS)].join(", ")}`,
				);
			}
			if (typeof value !== "boolean") {
				throw new UserConfigError(
					`Expected a boolean for \`${name}\` in \`configureFeatures\`, received: ${JSON.stringify(value)}`,
				);
			}
			this.features[name] = value;
		}
	}

	// "passthrough" is the default, no other value is explicitly required in code
	// but opt-out via "copy" is suggested
	setServerPassthroughCopyBehavior(behavior) {
		this.serverPassthroughCopyBehavior = behavior;
	}

	// During --watch and --serve, skip writing template output that is unchanged from the previous build
	setSkipUnchangedWrites(skip = true) {
		this.skipUnchangedWrites = Boolean(skip);
	}

	// Url transforms change page.url and work good with server side content-negotiation (e.g. i18n plugin)
	addUrlTransform(callback) {
		this.urlTransforms.push(callback);
	}

	/** @deprecated Use `setDataFileNames` instead. */
	setDataFileSuffixes(suffixArray) {
		this.logger?.warn(
			'`setDataFileSuffixes` is deprecated, use `setDataFileNames` instead, e.g. `setDataFileNames({ template: ["{name}.data.{js}", "{name}.data.{ext}"] })`.',
		);
		this.dataFileSuffixesOverride = suffixArray;
	}

	/** @deprecated Use `setDataFileNames` instead. */
	setDataFileBaseName(baseName) {
		this.logger?.warn(
			'`setDataFileBaseName` is deprecated, use `setDataFileNames` instead, e.g. `setDataFileNames({ directory: ["index.data.{js}", "index.data.{ext}"] })`.',
		);
		this.dataFileDirBaseNameOverride = baseName;
	}

	/**
	 * @param {{template?: Array<string>|false, directory?: Array<string>|false}|false} names - `false` disables data files.
	 */
	setDataFileNames(names = {}) {
		if (names === false) {
			names = { template: false, directory: false };
		}

		let normalized = {};
		for (let [key, patterns] of Object.entries(names)) {
			if (patterns === false) {
				patterns = [];
			} else if (
				!Array.isArray(patterns) ||
				patterns.some((pattern) => typeof pattern !== "string")
			) {
				throw new Error(
					`\`setDataFileNames\` expects \`${key}\` to be an Array of strings or \`false\`.`,
				);
			}
			normalized[key] = patterns;
		}
		this.dataFileNames = { ...this.dataFileNames, ...normalized };
	}

	addTemplate(virtualInputPath, content, data) {
		// Lookups keys must be normalized
		virtualInputPath = TemplatePath.stripLeadingDotSlash(
			TemplatePath.standardizeFilePath(virtualInputPath),
		);
		if (this.virtualTemplates[virtualInputPath]) {
			throw new Error(
				"Virtual template conflict: you can’t add multiple virtual templates that have the same inputPath: " +
					virtualInputPath,
			);
		}

		this.virtualTemplates[virtualInputPath] = {
			inputPath: virtualInputPath,
			data,
			content,
		};
	}

	isVirtualTemplate(virtualInputPath) {
		return Boolean(this.virtualTemplates[virtualInputPath]);
	}

	#setDirectory(key, dir) {
		if (this.isPluginExecution()) {
			throw new Error(
				"The `set*Directory` configuration API methods are not yet allowed in plugins.",
			);
		}
		this.directoryAssignments[key] = dir;
	}

	setInputDirectory(dir) {
		this.#setDirectory("input", dir);
	}

	setOutputDirectory(dir) {
		this.#setDirectory("output", dir);
	}

	setDataDirectory(dir) {
		this.#setDirectory("data", dir);
	}

	setIncludesDirectory(dir) {
		this.#setDirectory("includes", dir);
	}

	setLayoutsDirectory(dir) {
		this.#setDirectory("layouts", dir);
	}

	// Resolve configured data, includes, and layouts directories from the project root (".") instead of the input directory
	setDirectoriesRelativeTo(dir) {
		if (this.isPluginExecution()) {
			throw new Error(
				"The `setDirectoriesRelativeTo` configuration API method is not yet allowed in plugins.",
			);
		}
		if (dir !== ".") {
			throw new Error(
				`Invalid \`setDirectoriesRelativeTo\` value: ${JSON.stringify(dir)}. Only "." (the project root) is supported.`,
			);
		}
		this.directoriesRelativeTo = dir;
	}

	// Some data keywords in Eleventy are reserved, throw an error if an application tries to set these.
	setFreezeReservedData(bool) {
		this.freezeReservedData = !!bool;
	}

	// Global data is frozen and shared across templates, opt out to give each template its own mutable copy.
	setFreezeGlobalData(bool) {
		this.freezeGlobalData = !!bool;
	}

	addDateParsing(callback) {
		if (typeof callback === "function") {
			this.customDateParsingCallbacks.add(callback);
		} else {
			throw new Error("addDateParsing expects a function argument.");
		}
	}

	// IANA time zone used for `date` strings without an offset (Temporal by default, or an `adapter` function).
	setDateTimeZone(zone, options) {
		this.dateTimeZone = getTimeZoneParser(zone, options);
	}

	// 3.0.0-alpha.18 started merging conflicts here (when possible), issue #3389
	addGlobalData(name, data) {
		name = this.getNamespacedName(name);
		if (this.globalData[name]) {
			if (isPlainObject(this.globalData[name]) && isPlainObject(data)) {
				DeepCopy(this.globalData[name], data);
			} else {
				debug("Warning: overwriting a previous value set with addGlobalData(%o)", name);
				this.globalData[name] = data;
			}
		} else {
			this.globalData[name] = data;
		}
		return this;
	}

	addNunjucksGlobal(name, globalType) {
		name = this.getNamespacedName(name);

		if (this.nunjucks.globals[name]) {
			debug("Warning, overwriting a Nunjucks global with `addNunjucksGlobal(%o)`", name);
		}

		if (typeof globalType === "function") {
			this.nunjucks.globals[name] = this.#decorateCallback(`"${name}" Nunjucks Global`, globalType);
		} else {
			this.nunjucks.globals[name] = globalType;
		}
	}

	addTransform(name, callback) {
		name = this.getNamespacedName(name);

		this.transforms[name] = this.#decorateCallback(`"${name}" Transform`, callback);
	}

	addPreprocessor(name, fileExtensions, callback) {
		name = this.getNamespacedName(name);

		this.preprocessors[name] = {
			filter: fileExtensions,
			callback: this.#decorateCallback(`"${name}" Preprocessor`, callback),
		};
	}

	addLinter(name, callback) {
		name = this.getNamespacedName(name);

		this.linters[name] = this.#decorateCallback(`"${name}" Linter`, callback);
	}

	addLayoutAlias(from, to) {
		this.layoutAliases[from] = to;
	}

	setLayoutResolution(resolution) {
		this.layoutResolution = !!resolution;
	}

	// compat
	enableLayoutResolution() {
		this.layoutResolution = true;
	}

	/**
	 * @param {object} [options]
	 * @param {"error"|"allow"} [options.missingExtensions]
	 * @param {boolean} [options.allowMissingExtensions] - Alias for `missingExtensions`
	 * @param {"error"|"allow"} [options.caseCollisions]
	 * @param {"error"|"warn"|"allow"} [options.tagCaseCollisions]
	 * @param {"error"|"warn"|"allow"} [options.passthroughCaseMismatch]
	 * @param {"end"|"immediate"} [options.logErrors] - CLI builds log errors after all other output by default
	 */
	configureErrorReporting(options = {}) {
		let { allowMissingExtensions, ...rest } = options;
		// `allowMissingExtensions` is an alias for `missingExtensions`
		if (allowMissingExtensions !== undefined && rest.missingExtensions === undefined) {
			rest.missingExtensions = allowMissingExtensions ? "allow" : "error";
		}
		Object.assign(this.errorReporting, rest);
	}

	/**
	 * @param {string} name - `configureErrorReporting` option name
	 * @param {string} value
	 * @returns {boolean}
	 */
	checkErrorReporting(name, value) {
		return this.errorReporting[name] === value;
	}

	/*
	 * Collections
	 */

	// get config defined collections
	getCollections() {
		return this.collections;
	}

	getCollectionOptions(name) {
		return this.collectionOptions[name] || {};
	}

	/**
	 * @param {string} name
	 * @param {Function} callback
	 * @param {object} [options]
	 * @param {boolean} [options.defer] Run after templates are added to collections (but before templates that paginate over `collections`), for collections that include their own consumers (#4182)
	 */
	addCollection(name, callback, options = {}) {
		name = this.getNamespacedName(name);

		if (this.collections[name]) {
			throw new UserConfigError(
				`config.addCollection(${name}) already exists. Try a different name for your collection.`,
			);
		}

		this.collections[name] = callback;
		this.collectionOptions[name] = options;
	}

	augmentFunctionContext(fn, options) {
		let t = typeof fn;
		if (t !== "function") {
			throw new UserConfigError(
				"Invalid type passed to `augmentFunctionContext`—function was expected and received: " + t,
			);
		}

		return augmentFunction(fn, options);
	}

	setConcurrency(number) {
		if (typeof number !== "number") {
			throw new UserConfigError("Argument passed to `setConcurrency` must be a number.");
		}
		// Also rejects NaN, which would otherwise skip rendering entirely.
		if (!(number > 0)) {
			throw new UserConfigError("Argument passed to `setConcurrency` must be greater than 0.");
		}

		this.#concurrency = number;
	}

	getConcurrency() {
		return this.#concurrency;
	}

	addExperimentalBehavior(flag) {
		this.logger?.warn(
			`Experimental behavior enabled: ${flag}. Experimental APIs can change at any time.`,
		);
		this.#experimentalFlags.push(flag);
	}

	getMergingConfigObject() {
		let obj = {
			// filters removed in 1.0 (use addTransform instead)
			transforms: this.transforms,
			linters: this.linters,
			preprocessors: this.preprocessors,
			globalData: this.globalData,
			layoutAliases: this.layoutAliases,
			layoutResolution: this.layoutResolution,
			passthroughCopiesHtmlRelative: this.passthroughCopiesHtmlRelative,
			passthroughCopies: this.passthroughCopies,
			passthroughCopyOptions: this.passthroughCopyOptions,

			// Liquid
			liquidOptions: this.liquid.options,
			liquidTags: this.liquid.tags,
			liquidFilters: this.liquid.filters,
			liquidShortcodes: this.liquid.shortcodes,
			liquidPairedShortcodes: this.liquid.pairedShortcodes,
			liquidParameterParsing: this.liquid.parameterParsing,

			// Nunjucks
			nunjucksEnvironmentOptions: this.nunjucks.environmentOptions,
			nunjucksLoaders: this.nunjucks.loaders,
			nunjucksPrecompiledTemplates: this.nunjucks.precompiledTemplates,
			nunjucksFilters: this.nunjucks.filters,
			nunjucksAsyncFilters: this.nunjucks.asyncFilters,
			nunjucksTags: this.nunjucks.tags,
			nunjucksGlobals: this.nunjucks.globals,
			nunjucksAsyncShortcodes: this.nunjucks.asyncShortcodes,
			nunjucksShortcodes: this.nunjucks.shortcodes,
			nunjucksAsyncPairedShortcodes: this.nunjucks.asyncPairedShortcodes,
			nunjucksPairedShortcodes: this.nunjucks.pairedShortcodes,

			// 11ty.js
			javascriptFunctions: this.javascript.functions, // filters and shortcodes, combined
			javascriptShortcodes: this.javascript.shortcodes,
			javascriptPairedShortcodes: this.javascript.pairedShortcodes,
			javascriptFilters: this.javascript.filters,

			// Markdown
			markdownHighlighter: this.markdownHighlighter,

			libraryOverrides: this.libraryOverrides,
			dynamicPermalinks: this.dynamicPermalinks,
			permalinkCollapseMatchingFolder: this.permalinkCollapseMatchingFolder,
			useGitIgnore: this.useGitIgnore,
			ignores: this.ignores,
			watchIgnores: this.watchIgnores,
			watchJavaScriptDependencies: this.watchJavaScriptDependencies,
			additionalWatchTargets: this.additionalWatchTargets,
			watchTargetsConfigReset: this.watchTargetsConfigReset,
			serverOptions: this.serverOptions,
			chokidarConfig: this.chokidarConfig,
			watchThrottleWaitTime: this.watchThrottleWaitTime,
			frontMatterParsingOptions: this.frontMatterParsingOptions,
			dataExtensions: this.dataExtensions,
			extensionMap: this.extensionMap,
			extensionMapClasses: this.extensionMapClasses,
			quietMode: this.quietMode,
			events: this.events,
			benchmarkManager: this.benchmarkManager,
			plugins: this.plugins,
			useTemplateCache: this.useTemplateCache,
			precompiledCollections: this.precompiledCollections,
			features: this.features,
			dataFilterSelectors: this.dataFilterSelectors,
			libraryAmendments: this.libraryAmendments,
			serverPassthroughCopyBehavior: this.serverPassthroughCopyBehavior,
			skipUnchangedWrites: this.skipUnchangedWrites,
			urlTransforms: this.urlTransforms,
			// Frozen so `Merge` keeps it as is (a deep copy drops `override:` prefixes in template data)
			virtualTemplates: Object.freeze({ ...this.virtualTemplates }),
			// `directories` and `directoryAssignments` are merged manually prior to plugin processing
			freezeReservedData: this.freezeReservedData,
			freezeGlobalData: this.freezeGlobalData,
			customDateParsing: this.customDateParsingCallbacks,
			dateTimeZone: this.dateTimeZone,
			errorReporting: this.errorReporting,
			experimentalFlags: this.#experimentalFlags,
		};

		if (Array.isArray(this.dataFileSuffixesOverride)) {
			// no upstream merging of this array, so we add the override: prefix
			obj["override:dataFileSuffixes"] = this.dataFileSuffixesOverride;
		}

		if (this.dataFileDirBaseNameOverride) {
			obj.dataFileDirBaseNameOverride = this.dataFileDirBaseNameOverride;
		}

		if (this.dataFileNames) {
			obj.dataFileNames = this.dataFileNames;
		}

		// Configuration API methods win over the config return object
		if (this.htmlTemplateEngine !== undefined) {
			obj.htmlTemplateEngine = this.htmlTemplateEngine;
		}

		if (this.markdownTemplateEngine !== undefined) {
			obj.markdownTemplateEngine = this.markdownTemplateEngine;
		}

		return obj;
	}

	// Throws an error (no backwards compat)
	get DateTime() {
		// this.DateTime removed in v4
		throw new Error(
			'Luxon’s DateTime property in configuration was removed in Eleventy v4. Please `import { DateTime } from "luxon"` directly.',
		);
	}

	_normalizeTemplateFormats() {
		throw new Error("The internal _normalizeTemplateFormats() method was removed in Eleventy v3");
	}

	configureTemplateHandling() {
		// Was used for sync/async swapping on file write operations
		throw new Error("Internal configuration API method `configureTemplateHandling` was removed.");
	}

	setDataDeepMerge(deepMerge) {
		if (Boolean(deepMerge) === false) {
			throw new Error(
				"The `setDataDeepMerge(false)` Configuration API feature was removed in Eleventy v4. Read more at https://github.com/11ty/eleventy/issues/3937",
			);
		}
	}

	// No-op functions for backwards compat
	addHandlebarsHelper() {}
	setPugOptions() {}
	setEjsOptions() {}
	addHandlebarsShortcode() {}
	addPairedHandlebarsShortcode() {}

	// Used by the Upgrade Helper Plugin v1 (no longer relevant)
	// https://github.com/11ty/eleventy-upgrade-help/blob/v1.x/src/data-deep-merge.js#L5-L9
	isDataDeepMergeModified() {}

	// No-op from v2
	setBrowserSyncConfig() {}
}
