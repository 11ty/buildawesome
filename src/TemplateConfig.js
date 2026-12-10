import { EventEmitter } from "node:events";
import { Merge, TemplatePath, isPlainObject } from "@11ty/eleventy-utils";

import chalk from "./Adapters/Packages/chalk.js";
import getDefaultConfig from "./Adapters/getDefaultConfig.js";
import { createDebug } from "./Util/DebugLogUtil.js";
import { DynamicImportRaw } from "./Util/Require.js";
import BaseError from "./Errors/BaseError.js";
import UserConfig from "./UserConfig.js";
import GlobalDependencyMap from "./GlobalDependencyMap.js";
import { TemplateQueryRegistry } from "./Util/TemplateQuery.js";
import ExistsCache from "./Util/ExistsCache.js";
import { getDisabledCollectionsError } from "./Util/DisabledCollections.js";
import ProjectTemplateFormats from "./Util/ProjectTemplateFormats.js";
import { expandEligibleJavaScriptFilePaths } from "./Util/FilePathUtil.js";

// In a list of config paths, stands for the project's config file found by its default names
const AUTO_CONFIG = "auto";

function getDefaultConfigPaths() {
	return [
		...expandEligibleJavaScriptFilePaths("buildawesome.config"),
		".eleventy.js", // intentionally has never included other JS extensions
		...expandEligibleJavaScriptFilePaths("eleventy.config"),
	];
}

const debug = createDebug("TemplateConfig");

// Flat merged config keys kept as aliases of the nested `liquid`, `nunjucks` and `javascript` objects
const FLAT_ENGINE_ALIASES = {
	liquidOptions: ["liquid", "options"],
	liquidTags: ["liquid", "tags"],
	liquidFilters: ["liquid", "filters"],
	liquidShortcodes: ["liquid", "shortcodes"],
	liquidPairedShortcodes: ["liquid", "pairedShortcodes"],
	liquidParameterParsing: ["liquid", "parameterParsing"],
	nunjucksEnvironmentOptions: ["nunjucks", "environmentOptions"],
	nunjucksLoaders: ["nunjucks", "loaders"],
	nunjucksPrecompiledTemplates: ["nunjucks", "precompiledTemplates"],
	nunjucksFilters: ["nunjucks", "filters"],
	nunjucksAsyncFilters: ["nunjucks", "asyncFilters"],
	nunjucksTags: ["nunjucks", "tags"],
	nunjucksGlobals: ["nunjucks", "globals"],
	nunjucksShortcodes: ["nunjucks", "shortcodes"],
	nunjucksAsyncShortcodes: ["nunjucks", "asyncShortcodes"],
	nunjucksPairedShortcodes: ["nunjucks", "pairedShortcodes"],
	nunjucksAsyncPairedShortcodes: ["nunjucks", "asyncPairedShortcodes"],
	javascriptFunctions: ["javascript", "functions"],
	javascriptFilters: ["javascript", "filters"],
	javascriptShortcodes: ["javascript", "shortcodes"],
	javascriptPairedShortcodes: ["javascript", "pairedShortcodes"],
};

function addFlatEngineAliases(mergedConfig) {
	for (let [flatKey, [group, key]] of Object.entries(FLAT_ENGINE_ALIASES)) {
		mergedConfig[group] ??= {};

		// Flat keys from config return objects merge under Configuration API values
		if (Object.hasOwn(mergedConfig, flatKey)) {
			let flatValue = mergedConfig[flatKey];
			let nestedValue = mergedConfig[group][key];
			mergedConfig[group][key] =
				nestedValue === undefined
					? flatValue
					: Merge({}, { value: flatValue }, { value: nestedValue }).value;
		}

		Object.defineProperty(mergedConfig, flatKey, {
			get: () => mergedConfig[group][key],
			set: (value) => {
				mergedConfig[group][key] = value;
			},
			enumerable: true,
			configurable: true,
		});
	}
}

/**
 * @module 11ty/eleventy/TemplateConfig
 */

/**
 * Config as used by the template.
 * @typedef {object} module:11ty/eleventy/TemplateConfig~TemplateConfig~config
 * @property {String} [pathPrefix] - The path prefix.
 */

/**
 * Errors in eleventy config.
 * @ignore
 */
class ConfigError extends BaseError {}

/**
 * Errors in eleventy plugins.
 * @ignore
 */
class PluginError extends BaseError {}

/**
 * Config for a template.
 * @ignore
 * @param {{}} customRootConfig - tbd.
 * @param {String|Array<String>} projectConfigPath - Paths to local project config, run in order (`auto` for the default one).
 */
class TemplateConfig {
	#templateFormats;
	#cliTemplateFormats;
	#runMode;
	#configManuallyDefined = false;
	/** @type {UserConfig} */
	#userConfig = new UserConfig();
	#existsCache = new ExistsCache();
	#usesGraph;
	#queryRegistry = new TemplateQueryRegistry();
	/** @type {Array<string>} config paths in the order they run, `auto` for the one found by default names */
	#configEntries = [];
	#activeConfigPaths;
	/** @type {string|undefined} */
	#pathPrefixOverride;

	constructor(customRootConfig, projectConfigPath) {
		// Internal synchronous events, scoped to this instance (not cleared on config reset).
		this.eventBus = new EventEmitter();

		/**
		 * @type {String}
		 * @description Path to local project config.
		 * @default buildawesome.config.js
		 */
		if (projectConfigPath !== undefined) {
			this.#setConfigEntries(projectConfigPath);
		} else {
			this.#configEntries = [AUTO_CONFIG];
		}

		if (customRootConfig) {
			/**
			 * @type {object}
			 * @description Custom root config.
			 */
			this.customRootConfig = customRootConfig;
			debug("Warning: Using custom root config!");
		} else {
			this.customRootConfig = null;
		}

		this.hasConfigMerged = false;
		this.isEsm = false;

		// Wire up exists API to user config
		this.userConfig.exists = (filePath) => {
			return this.existsCache.exists(filePath);
		};

		this.#addInternalEventListeners();
	}

	#addInternalEventListeners() {
		this.userConfig.events.on("buildawesome#templatemodified", (inputPath, metadata = {}) => {
			// Issue #3569, the file may have been added (or deleted)
			this.#existsCache.delete(inputPath);
		});
	}

	// Internal (`#` prefixed) event listeners are singletons, cleared at the start of each build
	resetUserConfigEvents() {
		this.userConfig.events.reset();
		this.#addInternalEventListeners();
	}

	get userConfig() {
		return this.#userConfig;
	}

	get aggregateBenchmark() {
		return this.userConfig.benchmarks.aggregate;
	}

	/* Setter for Logger */
	setLogger(logger) {
		this.logger = logger;
		this.userConfig.logger = this.logger;
	}

	/* Setter for Directories instance */
	setDirectories(directories) {
		this.directories = directories;
		this.userConfig.directories = directories.getUserspaceInstance();
	}

	/* Setter for TemplateFormats instance */
	setTemplateFormats(templateFormats) {
		this.#templateFormats = templateFormats;
		this.#syncCommandLineTemplateFormats();
	}

	// Expose `--formats` as `$config.templateFormats` in the configuration callback.
	#syncCommandLineTemplateFormats() {
		let formats = this.#templateFormats?.getCommandLineFormats();
		this.#cliTemplateFormats = formats ? Object.freeze(formats) : undefined;
		if (this.#cliTemplateFormats) {
			this.userConfig.templateFormats = this.#cliTemplateFormats;
		}
	}

	get templateFormats() {
		if (!this.#templateFormats) {
			this.#templateFormats = new ProjectTemplateFormats();
		}
		return this.#templateFormats;
	}

	/* Backwards compat */
	get inputDir() {
		return this.directories.input;
	}

	setRunMode(runMode) {
		this.#runMode = runMode;
	}

	isWatchOrServe() {
		return this.#runMode === "watch" || this.#runMode === "serve";
	}

	shouldSpiderJavaScriptDependencies() {
		// not for a standard build
		return this.isWatchOrServe() && this.getConfig().watchJavaScriptDependencies;
	}

	/**
	 * Normalises local project config file path.
	 *
	 * @method
	 * @returns {String|undefined} - The normalised local project config file path.
	 */
	getLocalProjectConfigFile() {
		return this.getActiveConfigPaths()[0];
	}

	/**
	 * Every path a config file may be at: each one given, and each default name where `auto` is one of them.
	 *
	 * @returns {Array<string>}
	 */
	getLocalProjectConfigFiles() {
		return TemplatePath.addLeadingDotSlashArray(
			this.#configEntries.flatMap((entry) =>
				entry === AUTO_CONFIG ? getDefaultConfigPaths() : [entry],
			),
		);
	}

	/**
	 * The config files that run, in order: each one given, and the first default name found for `auto`.
	 *
	 * @returns {Array<string>}
	 */
	getActiveConfigPaths() {
		if (!this.#activeConfigPaths) {
			let paths = this.#configEntries.flatMap((entry) => {
				if (entry !== AUTO_CONFIG) {
					return [entry];
				}
				let found = getDefaultConfigPaths().find((path) => this.existsCache.exists(path));
				return found ? [found] : [];
			});
			this.#activeConfigPaths = Array.from(new Set(TemplatePath.addLeadingDotSlashArray(paths)));
		}
		return this.#activeConfigPaths;
	}

	getActiveConfigPath() {
		return this.getActiveConfigPaths()[0];
	}

	// A path, a list of paths (`auto` among them for the default names), or falsy for no config file
	#setConfigEntries(paths) {
		this.#configManuallyDefined = true;
		this.#activeConfigPaths = undefined;
		this.#configEntries = (Array.isArray(paths) ? paths : [paths]).filter(
			(path) => typeof path === "string" && path !== "",
		);
	}

	setProjectUsingEsm(isEsmProject) {
		this.isEsm = !!isEsmProject;
	}

	getIsProjectUsingEsm() {
		return this.isEsm;
	}

	/**
	 * Resets the configuration.
	 */
	async reset() {
		this.#existsCache.reset();
		this.userConfig.reset(); // allocates a new event emitter
		this.#addInternalEventListeners();
		this.#syncCommandLineTemplateFormats();
		this.usesGraph.reset(); // needs to be before forceReloadConfig #3711

		// await this.initializeRootConfig();
		await this.forceReloadConfig();

		// Clear the compile cache
		this.eventBus.emit("buildawesome.compilecachereset");
	}

	hasInitialized() {
		return this.hasConfigMerged;
	}

	/**
	 * Async-friendly init method
	 */
	async init(overrides) {
		this.#activeConfigPaths = undefined; // reset

		await this.initializeRootConfig();

		if (overrides) {
			this.appendToRootConfig(overrides);
		}

		this.config = await this.mergeConfig();
		this.hasConfigMerged = true;

		// The user config callback (and plugins) may have created files or directories, so any
		// listings cached while resolving the config are now stale. Drop them; later lookups refill.
		this.#existsCache.reset();
	}

	/**
	 * Force a reload of the configuration object.
	 */
	async forceReloadConfig() {
		this.hasConfigMerged = false;
		await this.init();
	}

	/**
	 * Returns the config object.
	 *
	 * @returns {{}} - The config object.
	 */
	getConfig() {
		if (!this.hasConfigMerged) {
			throw new Error("Invalid call to .getConfig(). Needs an .init() first.");
		}

		return this.config;
	}

	/**
	 * Overwrites the config path.
	 *
	 * @param {String|Array<String>} path - The new config paths, run in order (`auto` for the default one).
	 */
	async setProjectConfigPath(path) {
		this.#setConfigEntries(path);

		if (this.hasConfigMerged) {
			// merge it again
			await this.forceReloadConfig();
		}
	}

	/**
	 * Overwrites the path prefix.
	 *
	 * @param {String} pathPrefix - The new path prefix.
	 */
	setPathPrefix(pathPrefix) {
		if (pathPrefix && pathPrefix !== "/") {
			debug("Setting pathPrefix to %o", pathPrefix);
			this.#pathPrefixOverride = pathPrefix;
			this.userConfig.pathPrefix = pathPrefix;
		}
	}

	/**
	 * Gets the current path prefix denoting the root folder the output will be deployed to
	 *
	 *  @returns {String} - The path prefix string
	 */
	getPathPrefix() {
		if (this.#pathPrefixOverride) {
			return this.#pathPrefixOverride;
		}

		if (!this.hasConfigMerged) {
			throw new Error("Config has not yet merged. Needs `init()`.");
		}

		return this.config?.pathPrefix;
	}

	/**
	 * Bootstraps the config object.
	 */
	async initializeRootConfig() {
		this.rootConfig = this.customRootConfig;
		if (!this.rootConfig) {
			this.rootConfig = await getDefaultConfig();
		}

		if (typeof this.rootConfig === "function") {
			// Not yet using async in defaultConfig.js
			this.rootConfig = this.rootConfig.call(this, this.userConfig);
		}

		debug("Default Eleventy config %o", this.rootConfig);
	}

	/*
	 * Add additional overrides to the root config object, used for testing
	 *
	 * @param {object} - a subset of the return Object from the user’s config file.
	 */
	appendToRootConfig(obj) {
		Object.assign(this.rootConfig, obj);
	}

	/*
	 * Process the userland plugins from the Config
	 *
	 * @param {object} - the return Object from the user’s config file.
	 */
	async processPlugins({ dir, pathPrefix }) {
		this.userConfig.dir = dir;
		this.userConfig.pathPrefix = pathPrefix;

		// for Nested addPlugin calls, Issue #1925
		this.userConfig._enablePluginExecution();

		let storedActiveNamespace = this.userConfig.activeNamespace;
		for (let { plugin, options, pluginNamespace } of this.userConfig.plugins) {
			try {
				this.userConfig.activeNamespace = pluginNamespace;
				await this.userConfig._executePlugin(plugin, options);
			} catch (e) {
				let name = this.userConfig._getPluginName(plugin);
				let namespaces = [storedActiveNamespace, pluginNamespace].filter((entry) => !!entry);

				let namespaceStr = "";
				if (namespaces.length) {
					namespaceStr = ` (namespace: ${namespaces.join(".")})`;
				}

				throw new PluginError(
					`Error processing ${name ? `the \`${name}\`` : "a"} plugin${namespaceStr}`,
					e,
				);
			}
		}

		this.userConfig.activeNamespace = storedActiveNamespace;

		this.userConfig._disablePluginExecution();
	}

	/**
	 * Fetches and executes the local configuration file
	 *
	 * @returns {Promise<object>} merged - The merged config file object.
	 */
	async requireLocalConfigFile() {
		let localConfig = {};
		let exportedConfig = {};

		let missing = this.#configEntries.filter(
			(entry) => entry !== AUTO_CONFIG && !this.existsCache.exists(entry),
		);
		if (missing.length > 0) {
			throw new ConfigError(
				"A configuration file was specified but not found: " + missing.join(", "),
			);
		}

		let paths = this.getActiveConfigPaths();
		if (paths.length === 0) {
			debug(
				"Project config file not found (not an error—skipping). Looked in: %o",
				this.getLocalProjectConfigFiles(),
			);
		}

		for (let path of paths) {
			let result = await this.#requireConfigFile(path);
			// Later config files win where they set the same thing
			if (isPlainObject(result.exportedConfig)) {
				exportedConfig = Merge(exportedConfig, result.exportedConfig);
			}
			if (isPlainObject(result.localConfig)) {
				localConfig = Merge(localConfig || {}, result.localConfig);
			} else if (result.localConfig !== undefined) {
				localConfig = result.localConfig;
			}
		}

		return {
			localConfig,
			exportedConfig,
		};
	}

	async #requireConfigFile(path) {
		let localConfig;
		let exportedConfig = {};

		debug(`Merging default config with ${path}`);
		try {
			let { default: configDefaultReturn, config: exportedConfigObject } = await DynamicImportRaw(
				path,
				this.isEsm ? "esm" : "cjs",
			);

			exportedConfig = exportedConfigObject || {};

			if (this.directories && Object.keys(exportedConfigObject?.dir || {}).length > 0) {
				debug(
					"Setting directories via `config.dir` export from config file: %o",
					exportedConfigObject.dir,
				);
				this.directories.setViaConfigObject(exportedConfigObject.dir);
			}

			if (typeof configDefaultReturn === "function") {
				localConfig = await configDefaultReturn(this.userConfig);
			} else {
				localConfig = configDefaultReturn;
			}

			// Removed a check for `filters` in 3.0.0-alpha.6 (now using addTransform instead) https://v3.11ty.dev/docs/config/#transforms
		} catch (err) {
			let isModuleError =
				err instanceof Error && (err?.message || "").includes("Cannot find module");

			// TODO the error message here is bad and I feel bad (needs more accurate info)
			throw new ConfigError(
				`Error in your Eleventy config file '${path}'.` +
					(isModuleError ? chalk.cyan(" You may need to run `npm install`.") : ""),
				err,
			);
		}

		return { localConfig, exportedConfig };
	}

	/**
	 * Merges different config files together.
	 *
	 * @returns {Promise<object>} merged - The merged config file.
	 */
	async mergeConfig() {
		let { localConfig, exportedConfig } = await this.requireLocalConfigFile();

		// Merge `export const config = {}` with `return {}` in config callback
		if (isPlainObject(exportedConfig)) {
			localConfig = Merge(localConfig || {}, exportedConfig);
		}

		if (this.directories) {
			if (this.userConfig.directoriesRelativeTo === ".") {
				this.directories.setRelativeToProjectRoot(true);
			}

			if (Object.keys(this.userConfig.directoryAssignments || {}).length > 0) {
				debug(
					"Setting directories via set*Directory configuration APIs %o",
					this.userConfig.directoryAssignments,
				);
				this.directories.setViaConfigObject(this.userConfig.directoryAssignments);
			}

			if (localConfig && Object.keys(localConfig?.dir || {}).length > 0) {
				debug(
					"Setting directories via `dir` object return from configuration file: %o",
					localConfig.dir,
				);
				this.directories.setViaConfigObject(localConfig.dir);
			}
		}

		// `templateFormats` is an override via `setTemplateFormats` (ignore the synced command line value)
		if (
			this.userConfig?.templateFormats &&
			this.userConfig.templateFormats !== this.#cliTemplateFormats
		) {
			this.templateFormats.setViaConfig(this.userConfig.templateFormats);
		} else if (localConfig?.templateFormats || this.rootConfig?.templateFormats) {
			// Local project config or defaultConfig.js
			this.templateFormats.setViaConfig(
				localConfig.templateFormats || this.rootConfig?.templateFormats,
			);
		}

		let mergedConfig = Merge({}, this.rootConfig, localConfig);

		// Setup pathPrefix set via command line for plugin consumption
		if (this.#pathPrefixOverride) {
			mergedConfig.pathPrefix = this.#pathPrefixOverride;
		}

		// Returning a falsy value (e.g. "") from user config should reset to the default value.
		if (!mergedConfig.pathPrefix) {
			mergedConfig.pathPrefix = this.rootConfig.pathPrefix;
		}

		// This is not set in UserConfig.js so that getters aren’t converted to strings
		// We want to error if someone attempts to use a setter there.
		if (this.directories) {
			mergedConfig.directories = this.directories.getUserspaceInstance();
		}

		// Delay processing plugins until after the result of localConfig is returned
		// But BEFORE the rest of the config options are merged
		// this way we can pass directories and other template information to plugins

		await this.userConfig.events.emit("buildawesome.beforeconfig", this.userConfig);

		let pluginsBench = this.aggregateBenchmark.get("Processing plugins in config");
		pluginsBench.before();
		await this.processPlugins(mergedConfig);
		pluginsBench.after();

		// `addTemplateFormats` is additive (includes calls from plugins)
		this.templateFormats.addViaConfig(this.userConfig.templateFormatsAdded);
		mergedConfig.templateFormats = Object.freeze(this.templateFormats.getTemplateFormats());

		let eleventyConfigApiMergingObject = this.userConfig.getMergingConfigObject();

		if ("templateFormats" in eleventyConfigApiMergingObject) {
			throw new Error(
				"Internal error: templateFormats should not return from `getMergingConfigObject`",
			);
		}

		Merge(mergedConfig, eleventyConfigApiMergingObject);
		addFlatEngineAliases(mergedConfig);

		debug("Current configuration: %o", mergedConfig);

		let tagsKey = mergedConfig.keys?.tags;
		if (typeof tagsKey === "string" && tagsKey.includes(".")) {
			throw new ConfigError(
				`Nested properties are not supported in \`keys.tags\`, received: ${JSON.stringify(tagsKey)}`,
			);
		}

		if (mergedConfig.features?.collections === false) {
			let names = Object.keys(this.userConfig.getCollections());
			if (names.length > 0) {
				throw getDisabledCollectionsError(
					`\`$config.addCollection()\` cannot be used (received: ${names.join(", ")}).`,
				);
			}
			if (Object.keys(mergedConfig.precompiledCollections || {}).length > 0) {
				throw getDisabledCollectionsError("`$config.setPrecompiledCollections()` cannot be used.");
			}
		}

		// Add to the merged config too
		mergedConfig.uses = this.usesGraph;

		return mergedConfig;
	}

	/**
	 * @type {GlobalDependencyMap}
	 */
	get usesGraph() {
		if (!this.#usesGraph) {
			this.#usesGraph = new GlobalDependencyMap();
			this.#usesGraph.setTemplateConfig(this);
		}
		return this.#usesGraph;
	}

	// `query`/`queryAll` calls from JavaScript front matter
	get queryRegistry() {
		return this.#queryRegistry;
	}

	/**
	 * @type {ExistsCache}
	 */
	get existsCache() {
		return this.#existsCache;
	}
}

export default TemplateConfig;
