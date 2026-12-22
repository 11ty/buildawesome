import { Merge, TemplatePath } from "@11ty/eleventy-utils";

import { Watch } from "./Watch.js";

function stringifyOptions(options) {
	return JSON.stringify(options, function replacer(key, value) {
		if (typeof value === "function") {
			return value.toString();
		}

		return value;
	});
}

import BaseError from "./Errors/BaseError.js";
import { createDebug } from "./Util/DebugLogUtil.js";
import PathPrefixer from "./Util/PathPrefixer.js";
import checkPassthroughCopyBehavior from "./Util/PassthroughCopyBehaviorCheck.js";
import { getModulePackageJson } from "./Util/ImportJsonSync.js";
import { DynamicImport } from "./Util/Require.js";
import { isGlobMatch } from "./Util/GlobMatcher.js";

const debug = createDebug("Serve");

class ServeConfigError extends BaseError {}

const DEFAULT_SERVER_OPTIONS = {
	module: "@11ty/eleventy-dev-server",
	port: 8080,
	// pathPrefix: "/",
	// setup: function() {},
	// ready: function(server) {},
	// logger: { log: function() {}, info: function() {}, error: function() {} }
};

export default class Serve {
	#options;
	#eleventyConfig;
	#savedConfigOptions;
	#passthroughEntries;
	#initOptionsFetched = false;
	// Optional `close` function returned from the `setup` callback
	#setupClose;
	#chokidar;
	#passthroughCopyChangeCallback;
	// these are *not* normalized
	#watchTargets = new Set();
	#logger;

	get config() {
		if (!this.eleventyConfig) {
			throw new ServeConfigError("You need to set the eleventyConfig property on Serve.");
		}

		return this.eleventyConfig.getConfig();
	}

	set config(config) {
		throw new Error("It’s not allowed to set config on Serve. Set eleventyConfig instead.");
	}

	// Emulated passthrough copy: `[{ url, inputPath, dot, junk }]`
	setPassthroughCopies(entries) {
		this.#passthroughEntries = entries;

		if (!this._server || !entries) {
			return;
		}

		if ("setPassthroughCopies" in this._server) {
			this._server.setPassthroughCopies(entries);
		} else if ("setAliases" in this._server) {
			// Older versions of the dev server
			this._server.setAliases(
				Object.fromEntries(entries.map(({ url, inputPath }) => [url, inputPath])),
			);
		}
	}

	// Emulated passthrough copy files added or deleted after the build: `callback(operation, path)`
	onPassthroughCopyChange(callback) {
		this.#passthroughCopyChangeCallback = callback;
	}

	#removePassthroughEntriesForFile(filePath) {
		if (!this.#passthroughEntries) {
			return;
		}

		let inputPath = TemplatePath.addLeadingDotSlash(TemplatePath.standardizeFilePath(filePath));
		let entries = this.#passthroughEntries.filter((entry) => entry.inputPath !== inputPath);
		if (entries.length !== this.#passthroughEntries.length) {
			this.setPassthroughCopies(entries);
		}
	}

	get eleventyConfig() {
		if (!this.#eleventyConfig) {
			throw new ServeConfigError("You need to set the eleventyConfig property on Serve.");
		}

		return this.#eleventyConfig;
	}

	set eleventyConfig(config) {
		this.#eleventyConfig = config;

		if (checkPassthroughCopyBehavior(this.#eleventyConfig.userConfig, "serve")) {
			this.#eleventyConfig.userConfig.events.on(
				"buildawesome.passthroughentries",
				({ entries, incremental }) => {
					// Incremental builds only include changed passthroughs, so merge into existing entries
					if (incremental && this.#passthroughEntries) {
						let merged = new Map(this.#passthroughEntries.map((entry) => [entry.url, entry]));
						for (let entry of entries) {
							merged.set(entry.url, entry);
						}
						entries = Array.from(merged.values());
					}

					// for-free passthrough copy
					this.setPassthroughCopies(entries);
				},
			);
		}
	}

	get logger() {
		if (!this.#logger) {
			throw new Error("Internal error: missing ConsoleLogger instance.");
		}

		return this.#logger;
	}

	set logger(logger) {
		this.#logger = logger;
	}

	// TODO directorynorm
	setOutputDir(outputDir) {
		// TODO check if this is different and if so, restart server (if already running)
		// This applies if you change the output directory in your config file during watch/serve
		this.outputDir = outputDir;
	}

	static getDevServer() {
		// This happens on demand for performance purposes when not used by builds
		// https://github.com/11ty/eleventy/pull/3689
		return import("@11ty/eleventy-dev-server").then((i) => i.default);
	}

	async getServerModule(name) {
		try {
			if (!name || name === DEFAULT_SERVER_OPTIONS.module) {
				return Serve.getDevServer();
			}

			// A server class or object passed directly
			if (typeof name !== "string") {
				if (typeof name.getServer !== "function") {
					throw new Error(
						`Eleventy server module requires a \`getServer\` static method. Could not find one on module: \`${name.name || typeof name}\``,
					);
				}

				return name;
			}

			// Look for peer dep in local project
			let projectNodeModulesPath = TemplatePath.absolutePath("./node_modules/");
			let serverPath = TemplatePath.absolutePath(projectNodeModulesPath, name);
			// No references outside of the project node_modules are allowed
			if (!serverPath.startsWith(projectNodeModulesPath)) {
				throw new Error("Invalid node_modules name for Eleventy server instance, received:" + name);
			}

			let serverPackageJson = getModulePackageJson(serverPath);
			// Normalize with `main` entry from
			if (TemplatePath.isDirectorySync(serverPath)) {
				if (serverPackageJson.main) {
					serverPath = TemplatePath.absolutePath(
						projectNodeModulesPath,
						name,
						serverPackageJson.main,
					);
				} else {
					throw new Error(
						`Eleventy server ${name} is missing a \`main\` entry in its package.json file. Traversed up from ${serverPath}.`,
					);
				}
			}

			let module = await DynamicImport(serverPath);

			if (!("getServer" in module)) {
				throw new Error(
					`Eleventy server module requires a \`getServer\` static method. Could not find one on module: \`${name}\``,
				);
			}

			if (serverPackageJson["11ty"]?.compatibility) {
				try {
					this.eleventyConfig.userConfig.versionCheck(serverPackageJson["11ty"].compatibility);
				} catch (e) {
					this.logger.warn(`Warning: \`${name}\` Plugin Compatibility: ${e.message}`);
				}
			}

			return module;
		} catch (e) {
			this.logger.error(
				"There was an error with your custom Eleventy server. We’re using the default server instead.\n" +
					e.message,
			);
			debug("Eleventy server error %o", e);

			return Serve.getDevServer();
		}
	}

	getForcedOutputLogger() {
		// Server logging overrides verbose values.
		return {
			log: (message) => {
				return this.logger.logWithOptions({ message, force: true });
			},
			info: (message) => {
				return this.logger.logWithOptions({ message, type: "info", force: true });
			},
			warn: (message) => {
				return this.logger.logWithOptions({ message, type: "warn", force: true });
			},
			error: (message) => {
				return this.logger.logWithOptions({ message, type: "error", force: true });
			},
		};
	}

	// How many pages the dev server can reach
	get clientCount() {
		return this._server?.updateServer?.clients?.size ?? 0;
	}

	get options() {
		if (this.#options) {
			return this.#options;
		}

		this.#options = Object.assign(
			{
				pathPrefix: PathPrefixer.normalizePathPrefix(this.config.pathPrefix),
				logger: this.getForcedOutputLogger(),
			},
			DEFAULT_SERVER_OPTIONS,
			this.config.serverOptions,
		);

		this.#savedConfigOptions = this.config.serverOptions;

		if (!this.#initOptionsFetched && this.getSetupCallback()) {
			throw new Error(
				"Init options have not yet been fetched in the setup callback. This probably means that `init()` has not yet been called.",
			);
		}

		return this.#options;
	}

	get server() {
		if (!this._server) {
			throw new Error("Missing server instance. Did you call .initServerInstance?");
		}

		return this._server;
	}

	async initServerInstance() {
		if (this._server) {
			return;
		}

		let serverModule = await this.getServerModule(this.options.module);

		if (this.options.module === DEFAULT_SERVER_OPTIONS.module) {
			// Fix for missing globs in Chokidar@4
			let copyWatch = new Watch(this.eleventyConfig);
			copyWatch.watchTargets(this.#watchTargets);
			copyWatch.addIgnores(this.#getPassthroughCopyWatchIgnores());

			await copyWatch.start();

			// Registered before the dev server’s own listeners so entries update before the reload
			copyWatch.on("add", (path) => this.#passthroughCopyChangeCallback?.("add", path));
			copyWatch.on("unlink", (path) => {
				this.#removePassthroughEntriesForFile(path);
				this.#passthroughCopyChangeCallback?.("delete", path);
			});

			this.#chokidar = copyWatch;
			this.options.chokidar = copyWatch;
		}

		// Static method `getServer` was already checked in `getServerModule`
		this._server = serverModule.getServer("eleventy-server", this.outputDir, this.options);

		this.setPassthroughCopies(this.#passthroughEntries);
	}

	getSetupCallback() {
		let setupCallback = this.config.serverOptions.setup;
		if (setupCallback && typeof setupCallback === "function") {
			return setupCallback;
		}
	}

	async #init() {
		let setupCallback = this.getSetupCallback();
		let opts = await setupCallback?.();
		this.#setupClose = undefined;

		if (setupCallback) {
			this.#initOptionsFetched = true;

			if (opts) {
				// `close` is for us, not a dev server option
				let { close, ...serverOptions } = opts;
				this.#setupClose = close;
				Merge(this.options, serverOptions);
			}
		}
	}

	#resetInit() {
		this.#options = undefined;
		this._initPromise = undefined;
		this.#initOptionsFetched = false;
	}

	async init() {
		if (!this._initPromise) {
			this._initPromise = this.#init();
		}

		return this._initPromise;
	}

	// Port comes in here from --port on the command line
	async serve(port) {
		this._commandLinePort = port;

		try {
			await this.#start(port);
		} catch (e) {
			// Open servers would keep the process running
			await this.close();
			throw e;
		}
	}

	async #start(port) {
		await this.init();
		await this.initServerInstance();

		this.server.serve(port || this.options.port);

		// Dev Server 2.0.7+: wait for the server URL to log before the initial build output
		if (typeof this.server.ready === "function") {
			await this.server.ready();
		}

		if (typeof this.config.serverOptions?.ready === "function") {
			if (typeof this.server.ready === "function") {
				await this.config.serverOptions?.ready(this.server);
			} else {
				throw new Error(
					"The `ready` option in Eleventy’s `setServerOptions` method requires a `ready` function on the Dev Server instance. If you’re using Eleventy Dev Server, you will need Dev Server 2.0.7+ or newer to use this feature.",
				);
			}
		}
	}

	async close() {
		let setupClose = this.#setupClose;
		if (setupClose) {
			this.#setupClose = undefined;
			// What `setup` returned is unusable once closed, so another `serve()` needs to run it again
			this.#resetInit();
		}

		await this.#closeServer(setupClose);
	}

	async #closeServer(setupClose) {
		if (this._server) {
			await this._server.close();

			this._server = undefined;
		}

		try {
			await setupClose?.();
		} catch (e) {
			// Not rethrown, so that a restart can continue
			this.logger.error(
				"There was an error in the `close` function returned from your server `setup` callback.\n" +
					e.message,
			);
		}
	}

	async sendError({ error }) {
		if (this._server) {
			await this.server.sendError({
				error,
			});
		}
	}

	// Older dev server versions and custom `serverOptions.module` servers may not implement this.
	async sendBuildStart() {
		if (this._server && typeof this.server.sendBuildStart === "function") {
			await this.server.sendBuildStart();
		}
	}

	// Careful with ignores here: https://github.com/11ty/eleventy/issues/1134
	// v4.0.0-alpha.11: reuses watchIgnores here to fix #4351
	#getPassthroughCopyWatchIgnores() {
		return this.eleventyConfig?.config?.watchIgnores ?? [];
	}

	// when the configuration file changes (but server options *may* not, which would otherwise trigger restart())
	resetConfig() {
		this.#watchTargets = new Set();
	}

	// After a configuration reset, so removed passthrough copy globs and changed `watchIgnores` apply
	async resetPassthroughCopyWatcher() {
		await this.#chokidar?.reset(this.#watchTargets, this.#getPassthroughCopyWatchIgnores());
	}

	// Restart the server entirely
	// We don’t want to use a native `restart` method (e.g. restart() in Vite) so that
	// we can correctly handle a `module` property change (changing the server type)
	async restart() {
		let previousSetupClose = this.#setupClose;

		// Blow away cached options, which re-runs the `setup` callback
		this.#resetInit();

		try {
			// Before `close()` so that the previous server survives a `setup` error
			await this.init();
		} catch (e) {
			this.logger.error(
				"The dev server could not restart with your new server options, so the previous server is still running.\n" +
					e.message,
			);
			throw e;
		}

		await this.#closeServer(previousSetupClose);

		// saved --port in `serve()`
		await this.#start(this._commandLinePort);
	}

	// checkPassthroughCopyBehavior check is called upstream in Core.js
	watchPassthroughCopy(globs = []) {
		for (let glob of globs) {
			this.#watchTargets.add(glob);
		}

		// if the watcher has already started, add the targets
		if (this.#chokidar) {
			this.#chokidar.watchTargets(globs);
		}
	}

	isEmulatedPassthroughCopyMatch(filepath) {
		return isGlobMatch(filepath, Array.from(this.#watchTargets));
	}

	hasOptionsChanged() {
		return (
			stringifyOptions(this.config.serverOptions) !== stringifyOptions(this.#savedConfigOptions)
		);
	}

	// Live reload the server
	async reload(reloadEvent = {}) {
		if (!this._server) {
			return;
		}

		// Restart the server if the options have changed
		if (this.hasOptionsChanged()) {
			debug("Server options changed, we’re restarting the server");
			await this.restart();
		} else {
			await this.server.reload(reloadEvent);
		}
	}
}
