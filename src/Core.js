import { relative } from "node:path";

import { TemplatePath } from "@11ty/eleventy-utils";

import { CoreFs } from "./CoreFs.js";
import { IncrementalColdStart } from "./IncrementalColdStart.js";
import Serve from "./Serve.js";
import { Watch } from "./Watch.js";
import WatchQueue from "./WatchQueue.js";
import WatchTargets from "./WatchTargets.js";
import JavaScriptDependencies from "./Util/JavaScriptDependencies.js";
import BaseError from "./Errors/BaseError.js";

// Utils
import { createDebug } from "./Util/DebugLogUtil.js";
import checkPassthroughCopyBehavior from "./Util/PassthroughCopyBehaviorCheck.js";
import PathPrefixer from "./Util/PathPrefixer.js";
import PathNormalizer from "./Util/PathNormalizer.js";
import { isGlobMatch, isDynamicPattern } from "./Util/GlobMatcher.js";
import { OutputHashes } from "./Util/OutputHashes.js";
import { TransformCache } from "./Util/TransformCache.js";
import { SIDECAR_SUFFIX } from "./Data/Editable.js";

const debug = createDebug("Core");

export default class Core extends CoreFs {
	/** @type {boolean} */
	#isStopping = false;
	/** @type {Watch|undefined} `addPassthroughCopy` sources bypass project ignores (#3543) */
	#passthroughCopyWatcher;

	/** @type {WatchQueue} */
	#watchQueue;

	#watchDelay;
	#interrupted = false;

	/** @type {OutputHashes} */
	#outputHashes = new OutputHashes();
	/** @type {TransformCache} */
	#transformCache = new TransformCache();
	/** @type {Set<string>|undefined} JavaScript modules used by configuration or data files */
	#nonTemplateJavaScriptDependencies;

	/** @type {IncrementalColdStart|undefined} */
	#incrementalColdStart;

	get outputHashes() {
		return this.#outputHashes;
	}

	get watchQueue() {
		if (!this.#watchQueue) {
			this.#watchQueue = new WatchQueue();
		}
		return this.#watchQueue;
	}

	async initializeConfig(initOverrides) {
		await super.initializeConfig(initOverrides);

		// Careful to make sure the previous server closes on SIGINT, issue #3873
		if (!this.eleventyServe) {
			/** @type {object} */
			this.eleventyServe = new Serve();
			this.eleventyServe.onPassthroughCopyChange((operation, path) =>
				this.#updateEmulatedPassthroughCopy(operation, path),
			);
		}

		this.eleventyServe.logger = this.logger;
		this.eleventyServe.eleventyConfig = this.eleventyConfig;

		// Used by templates to detect changed output in watch/serve
		this.eleventyConfig.outputHashes = this.#outputHashes;
		this.eleventyConfig.transformCache = this.#transformCache;

		/** @type {object} */
		this.watchTargets = new WatchTargets(this.eleventyConfig);
		this.watchTargets.add(this.config.additionalWatchTargets);
	}

	async resetConfig() {
		await super.resetConfig();

		this.#outputHashes.reset();
		this.#transformCache.reset();
		this.#incrementalColdStart?.resetConfig();

		// TODO set this.eleventyServe with this.getChokidarConfig()
		if (checkPassthroughCopyBehavior(this.config, this.runMode)) {
			this.eleventyServe.resetConfig();
		}
	}

	/**
	 * Starts Eleventy.
	 */
	async init(options = {}) {
		await super.init(options);

		// eleventyServe is always available, even when not in --serve mode
		// TODO directorynorm
		this.eleventyServe.setOutputDir(this.outputDir);

		if (checkPassthroughCopyBehavior(this.config, this.runMode)) {
			this.eleventyServe.watchPassthroughCopy(
				this.eleventyFiles.getGlobWatcherFilesForPassthroughCopy(),
			);
		}
	}

	get #coldStart() {
		if (!this.#incrementalColdStart) {
			this.#incrementalColdStart = new IncrementalColdStart(this);
		}
		return this.#incrementalColdStart;
	}

	async executeBuild(to = "fs", options = {}) {
		// Configuration (its `incrementalDiskCache` feature) decides whether state is saved
		await this.initOnce();

		if (!this.#coldStart.isEnabledFor(to)) {
			return super.executeBuild(to, options);
		}

		return this.#coldStart.run(options, () => super.executeBuild(to, options));
	}

	// The dev server watches emulated passthrough copy files without triggering a build (#3007)
	async #updateEmulatedPassthroughCopy(operation, path) {
		this.fileSystemSearch[operation](path);
		this.eleventyConfig.existsCache.delete(path);

		if (operation === "add") {
			try {
				await this.passthroughManager.addEmulatedPassthroughFile(path);
			} catch (e) {
				this.reportError(e);
			}
		}
	}

	/**
	 * @param {string} changedFilePath - File that triggered a re-run (added or modified)
	 */
	#resetFileInWatchQueue(changedFilePath) {
		// v3.1.0: `eleventy.templateModified` is no longer used internally
		// v4.0.0-alpha.8 `eleventy.templateModified` event removed

		// These listeners are not cleared on config reset (v4.0.0-alpha.8 removed some arguments here)
		this.eleventyConfig.eventBus.emit("buildawesome.resourcemodified", changedFilePath);

		this.config.events.emit("buildawesome#templatemodified", changedFilePath);
	}

	shouldTriggerConfigReset(changedFiles) {
		// looks for all eligible config files (not just the active one, handles config file rename)
		let configFilePaths = new Set(this.eleventyConfig.getLocalProjectConfigFiles());

		// https://www.11ty.dev/docs/watch-serve/#reset-configuration
		let resetConfigGlobs = WatchTargets.normalizeToGlobs(
			Array.from(this.config.watchTargetsConfigReset),
		);

		// Changed files are normalized by WatchQueue
		let normalizedConfigFilePaths = new Set(
			Array.from(configFilePaths, (configFilePath) => WatchQueue.normalizePath(configFilePath)),
		);

		for (let filePath of changedFiles) {
			if (normalizedConfigFilePaths.has(filePath)) {
				return true;
			}
			if (isGlobMatch(filePath, resetConfigGlobs)) {
				return true;
			}
		}

		for (let configFilePath of configFilePaths) {
			// Any dependencies of the config file changed
			let configFileDependencies = new Set(this.watchTargets.getDependenciesOf(configFilePath));

			for (let filePath of changedFiles) {
				if (configFileDependencies.has(filePath)) {
					return true;
				}
			}
		}

		return false;
	}

	// Checks the build queue to see if any configuration related files have changed
	#shouldResetConfig(activeQueue = []) {
		if (!activeQueue.length) {
			return false;
		}

		return this.shouldTriggerConfigReset(
			activeQueue.map((path) => {
				return PathNormalizer.normalizeSeperator(TemplatePath.addLeadingDotSlash(path));
			}),
		);
	}

	// e.g. `.gitignore` or `.eleventyignore`
	#isIgnoreFileChange(queue = []) {
		let normalize = (path) => TemplatePath.addLeadingDotSlash(TemplatePath.normalize(path));
		let ignoreFiles = new Set(this.eleventyFiles.getIgnoreFiles().map(normalize));
		return queue.some((path) => ignoreFiles.has(normalize(path)));
	}

	#isAdditionalWatchTarget(path) {
		let changedPath = TemplatePath.normalize(path);
		return this.config.additionalWatchTargets.flat().some((target) => {
			if (typeof target !== "string") {
				return false;
			}

			let targetPath = TemplatePath.normalize(target);
			if (isDynamicPattern(targetPath)) {
				return isGlobMatch(changedPath, [targetPath]);
			}

			return changedPath === targetPath || changedPath.startsWith(`${targetPath}/`);
		});
	}

	// Transforms can read files outside of a page’s content (e.g. images), so only templates and data files keep their output
	#canReuseTransforms(queue) {
		let extensionMap = this.eleventyFiles.extensionMap;
		let templateData = this.eleventyFiles.templateData;
		let dataFileGlobs = [
			...this.eleventyFiles.getGlobWatcherTemplateDataFiles(),
			// The data directory can be outside of the input directory
			...templateData.getGlobalDataGlob(),
			...(templateData.sidecars.isEnabled()
				? [templateData._getGlobalDataGlobByExtension(SIDECAR_SUFFIX.slice(1))]
				: []),
		].map((glob) => TemplatePath.stripLeadingDotSlash(glob));
		return queue.every(
			(path) => extensionMap.isFullTemplateFilePath(path) || isGlobMatch(path, dataFileGlobs),
		);
	}

	/* Awaits `buildawesome.reload` listeners after each reload, with `clients`: how many pages the dev server can reach.
	 * A staged build waits on them before its secondary stage
	 */
	async #sendReload(event) {
		await this.eleventyServe.reload(event);
		await this.config.events.emit("buildawesome.reload", {
			...event,
			clients: this.eleventyServe.clientCount,
		});
	}

	/* Tells the dev server what a build changed. A staged build reloads twice with the same `buildId`, its `build.stage`
	 * `primary` (the directly changed templates) then `secondary`
	 */
	async #reload(queue, passthroughCopyResults, templateResults, stage) {
		// Is a CSS input file and is not in the includes folder
		// TODO check output path file extension of this template (not input path)
		// TODO add additional API for this, maybe a config callback?
		let onlyCssChanges = this.watchQueue.hasAllQueueFiles((path) => {
			return (
				path.endsWith(".css") &&
				// TODO how to make this work with relative includes?
				!TemplatePath.startsWithSubPath(path, this.eleventyFiles.getIncludesDir())
			);
		});

		// Maps passthrough copy files to output URLs for CSS live reload (and full reloads for other changed files)
		let stylesheetUrls = new Set();
		let passthroughUrls = new Set();
		for (let entry of passthroughCopyResults) {
			for (let filepath in entry.map) {
				let src = TemplatePath.normalize(filepath);
				let dest = TemplatePath.stripLeadingSubPath(entry.map[filepath], this.outputDir);

				for (let queuedPath of queue) {
					let changedPath = TemplatePath.normalize(queuedPath);
					let url;
					if (changedPath === src) {
						url = "/" + dest;
					} else if (changedPath.startsWith(`${src}/`)) {
						// Emulated passthrough copy maps whole directories
						url = "/" + TemplatePath.join(dest, changedPath.slice(src.length + 1));
					} else {
						continue;
					}

					if (changedPath.endsWith(".css")) {
						stylesheetUrls.add(url);
					} else {
						passthroughUrls.add(url);
					}
				}
			}
		}

		// `addWatchTarget` files can change output Eleventy doesn’t track (e.g. a bundler in `eleventy.before`), unless a template declared them via `addDependencies`
		let uses = this.eleventyConfig.usesGraph;
		let isOutputsTracked =
			this.eleventyConfig.isWatchOrServe() &&
			!queue.some((path) => this.#isAdditionalWatchTarget(path) && !uses.hasDependants(path));

		let normalizedPathPrefix = PathPrefixer.normalizePathPrefix(this.config.pathPrefix);
		let matchingTemplates = templateResults
			.flat()
			// Only send templates whose output changed since the previous build
			.filter((entry) => Boolean(entry) && (!isOutputsTracked || entry.changed !== false))
			// only `url`, `inputPath`, and `content` are used: https://github.com/11ty/eleventy-dev-server/blob/1c658605f75224fdc76f68aebe7a412eeb4f1bc9/client/reload-client.js#L140
			// Copies without `rawInput` (Issue #3481): a staged build still passes the originals to `buildawesome.after`
			.map(({ rawInput, ...entry }) => ({
				...entry,
				url: PathPrefixer.joinUrlParts(normalizedPathPrefix, entry.url),
			}));

		await this.#sendReload({
			buildId: this.buildId,
			files: queue,
			subtype: onlyCssChanges ? "css" : undefined,
			build: {
				...(stage ? { stage } : {}),
				stylesheets: Array.from(stylesheetUrls),
				passthrough: Array.from(passthroughUrls),
				templates: matchingTemplates,
				// Signals that `templates` is filtered by changed output (not by `files`)
				outputs: isOutputsTracked,
			},
		});
	}

	async onPrimaryStage({ passthroughCopy, templates }) {
		try {
			await this.#reload(this.watchQueue.getActiveQueue(), passthroughCopy, templates, "primary");
		} catch (error) {
			this.eleventyServe.sendError({ error });
		}
	}

	async #rewatch() {
		if (this.watchQueue.isBuildRunning()) {
			// this.logger.forceLog("Waiting for previous build to finish…");
			return;
		}

		this.watchQueue.startBuild();

		if (this.runMode === "serve") {
			this.eleventyServe.sendBuildStart();
		}

		let queue = this.watchQueue.getActiveQueue();
		let isResetConfig = this.#shouldResetConfig(queue);
		let isIgnoreFileChange = this.#isIgnoreFileChange(queue);

		for (let p of queue) {
			this.#resetFileInWatchQueue(p, isResetConfig);
		}

		this.logger.forceLog(
			`Build starting${queue.length > 1 ? ` (${queue.length} queued changes)` : ""}…` +
				(isResetConfig ? " (configuration reset)" : ""),
		);

		await this.config.events.emit("buildawesome.beforewatch", queue);

		// Clear `import` cache for all files that triggered the rebuild (sync event)
		this.watchTargets.clearImportCacheFor(queue);

		// reset and reload global configuration
		if (isResetConfig) {
			// important: run this before config resets otherwise the handlers will disappear.
			await this.config.events.emit("buildawesome.reset");
			this.resetConfig();
		}

		await this.restart();
		await this.init({ viaConfigReset: isResetConfig });

		if (!this.#canReuseTransforms(queue)) {
			this.#transformCache.reset();
		}

		try {
			// A configuration reset can change anything (e.g. new passthrough copy)
			let [passthroughCopyResults, templateResults] = await this.executeBuild("fs", {
				forceFullBuild: isResetConfig,
			});

			// make sure this happens after write()
			if (isResetConfig || isIgnoreFileChange) {
				// Watcher ignores are only read when a watcher starts
				await this.startWatch();
			}
			if (isResetConfig) {
				await this.eleventyServe.resetPassthroughCopyWatcher();
			}

			this.watchTargets.reset();

			await this.#initWatchDependencies();

			// Add new deps to chokidar
			let newWatchTargets = this.watchTargets.getNewTargetsSinceLastReset();
			this.watcher.watchTargets(newWatchTargets);

			if (this.secondOrderResults) {
				await this.#reload(queue, [], this.secondOrderResults, "secondary");
			} else {
				await this.#reload(queue, passthroughCopyResults, templateResults);
			}
		} catch (error) {
			this.eleventyServe.sendError({
				error,
			});
		}

		this.watchQueue.finishBuild();

		// Re-fetch
		let pendingQueue = this.watchQueue.getPendingQueue();
		if (pendingQueue.length > 0) {
			await this.#rewatch();
		} else if (!this.#interrupted) {
			// also logs in startWatch for initial build
			this.logger.forceLog(`Waiting…`);
		}
	}

	/*
	 * SIGINT
	 */
	interrupt() {
		this.#interrupted = true;

		// Clear the queue to prevent additional builds
		this.watchQueue.reset();
	}

	/**
	 * @returns {module:11ty/eleventy/src/Benchmark/BenchmarkGroup~BenchmarkGroup}
	 */
	get watcherBench() {
		return this.bench.get("Watcher");
	}

	async waitThrottle() {
		if (this.#watchDelay) {
			clearTimeout(this.#watchDelay);
		}

		if (this.config.watchThrottleWaitTime > 0) {
			let { promise, resolve } = Promise.withResolvers();

			this.#watchDelay = setTimeout(resolve, this.config.watchThrottleWaitTime);

			return promise;
		}
	}

	// Triggers when files are modified on file system
	async triggerWatchRunForPath(path) {
		this.watchQueue.addToPendingQueue(path);

		await this.waitThrottle();

		try {
			await this.#rewatch();
		} catch (e) {
			this.watchQueue.finishBuild();

			// Errors thrown before `write()` (e.g. in `init()`) skip the `sendError` in `#rewatch`.
			this.eleventyServe.sendError({ error: e });

			this.reportError(e);

			if (e instanceof BaseError) {
				this.errorHandler.error(e, "Eleventy watch error");
			} else {
				this.errorHandler.fatal(e, "Eleventy fatal watch error");
				await this.close();
			}
		}

		// Internal event for testing
		// v4.0.0-alpha.8 swapped to async-friendly
		await this.config.events.emit("buildawesome.afterwatch");
	}

	/**
	 * Set up watchers and benchmarks.
	 *
	 * @async
	 * @method
	 */
	async startWatch() {
		if (this.projectPackageJsonPath) {
			this.watchTargets.add([relative(TemplatePath.getWorkingDir(), this.projectPackageJsonPath)]);
		}
		this.watchTargets.add(this.eleventyFiles.getGlobWatcherFiles());
		this.watchTargets.add(this.eleventyFiles.getIgnoreFiles());

		// Watch the local project config files
		this.watchTargets.add(this.eleventyConfig.getActiveConfigPaths());

		// Template and Directory Data Files
		this.watchTargets.add(this.eleventyFiles.getGlobWatcherTemplateDataFiles());

		let benchmark = this.watcherBench.get(
			"Watching JavaScript Dependencies (disable with `eleventyConfig.setWatchJavaScriptDependencies(false)`)",
		);
		benchmark.before();
		await this.#initWatchDependencies();
		benchmark.after();

		// Close previous watchers
		await Promise.all([this.watcher?.close(), this.#passthroughCopyWatcher?.close()]);

		// TODO improve unwatching if JS dependencies are removed (or files are deleted)
		let { targets, passthroughCopyTargets, ignores, projectIgnores } =
			await this.getWatchedTargets();
		debug("Watching for changes to: %o", targets);
		debug("Watching for passthrough copy changes to: %o", passthroughCopyTargets);

		// `watchThrottleWaitTime` already debounces partial template writes.
		this.watcher = new Watch(this.eleventyConfig, { awaitWriteFinish: false });
		this.watcher.watchTargets(targets);
		this.watcher.addIgnores(ignores);
		this.watcher.addIgnores(this.eleventyFiles.toWatcherIgnores(projectIgnores));

		this.#passthroughCopyWatcher = new Watch(this.eleventyConfig);
		this.#passthroughCopyWatcher.watchTargets(passthroughCopyTargets);
		this.#passthroughCopyWatcher.addIgnores(ignores);

		let watchers = [this.watcher, this.#passthroughCopyWatcher];
		await Promise.all(watchers.map((watcher) => watcher.start()));

		// This logs in #rewatch for rebuilds
		if (this.buildCount <= 1) {
			this.logger.forceLog("Waiting…");
		}

		for (let watcher of watchers) {
			watcher.on("change", (path) => this.#onWatchEvent("change", path));
			watcher.on("add", (path) => this.#onWatchEvent("add", path));
			watcher.on("unlink", (path) => this.#onWatchEvent("unlink", path));
		}
	}

	#onWatchEvent(event, path) {
		// Emulated passthrough copy logs from the server
		if (!this.eleventyServe.isEmulatedPassthroughCopyMatch(path)) {
			let label = { change: "changed", add: "added", unlink: "deleted" }[event];
			this.logger.forceLog(
				`File ${label}: ${TemplatePath.stripLeadingDotSlash(TemplatePath.standardizeFilePath(path))}${this.watchQueue.isBuildRunning() ? " (queued for next build)" : ""}`,
			);
		}

		if (event === "add") {
			this.fileSystemSearch.add(path);
		} else if (event === "unlink") {
			this.fileSystemSearch.delete(path);
		}

		// don’t await
		this.triggerWatchRunForPath(path);
	}

	/**
	 * Starts watching dependencies.
	 */
	async #initWatchDependencies() {
		if (!this.eleventyConfig.shouldSpiderJavaScriptDependencies()) {
			return;
		}

		// Template files .11ty.js
		let templateFiles = await this.eleventyFiles.getWatchPathCache();
		await this.watchTargets.addDependencies(templateFiles);

		// JavaScript layouts (#1812)
		let layoutFiles = [];
		for (let layout of this.eleventyConfig.usesGraph.getLayouts()) {
			let layoutPath = TemplatePath.addLeadingDotSlash(layout);
			if (await this.extensionMap.shouldSpiderJavaScriptDependencies(layoutPath)) {
				layoutFiles.push(layoutPath);
			}
		}
		await this.watchTargets.addDependencies(layoutFiles);

		// For incremental builds, a changed module only affects the templates that import it
		for (let templateFile of templateFiles) {
			this.eleventyConfig.usesGraph.addDependency(
				templateFile,
				await JavaScriptDependencies.getDependencies([templateFile]),
			);
		}

		// TODO use DirContains
		let dataDir = TemplatePath.stripLeadingDotSlash(this.templateData.getDataDir());
		function filterOutGlobalDataFiles(path) {
			return !dataDir || !TemplatePath.stripLeadingDotSlash(path).startsWith(dataDir);
		}

		// Config file dependencies
		await this.watchTargets.addDependencies(
			this.eleventyConfig.getActiveConfigPaths(),
			filterOutGlobalDataFiles,
		);

		// Deps from Global Data (that aren’t in the global data directory, everything is watched there)
		let globalDataDeps = this.templateData.getWatchPathCache();
		await this.watchTargets.addDependencies(globalDataDeps, filterOutGlobalDataFiles);

		let templateDataFiles = await this.eleventyFiles.getWatcherTemplateJavaScriptDataFiles();
		await this.watchTargets.addDependencies(templateDataFiles);

		let nonTemplateFiles = [
			...this.eleventyConfig.getActiveConfigPaths(),
			...(globalDataDeps ?? []),
			...templateDataFiles,
		].filter(Boolean);
		this.#nonTemplateJavaScriptDependencies = new Set(
			(await JavaScriptDependencies.getDependencies(nonTemplateFiles)).map((path) =>
				PathNormalizer.fullNormalization(path),
			),
		);
	}

	isJavaScriptDependencyOfTemplatesOnly(path) {
		let dependencies =
			this.#nonTemplateJavaScriptDependencies ??
			this.#incrementalColdStart?.nonTemplateJavaScriptDependencies;
		return dependencies !== undefined && !dependencies.has(PathNormalizer.fullNormalization(path));
	}

	/**
	 * Returns all watched paths
	 *
	 * @async
	 * @method
	 * @returns {Object} `targets` file paths, and `ignores` globs Array
	 */
	async getWatchedTargets() {
		return {
			targets: await this.watchTargets.getTargets(),
			ignores: this.eleventyFiles.getGlobWatcherIgnores(),
			passthroughCopyTargets: this.eleventyFiles.getGlobWatcherFilesForCopiedPassthroughCopy(),
			projectIgnores: this.eleventyFiles.getGlobWatcherProjectIgnores(),
		};
	}

	/**
	 * Start watching files
	 *
	 * @async
	 * @method
	 */
	async watch() {
		this.watcherBench.setMinimumThresholdMs(500);
		this.watcherBench.reset();

		// Note that watching indirectly depends on this for fetching dependencies from JS files
		// See: TemplateWriter:pathCache and WatchTargets
		// No-op without a server
		this.eleventyServe.sendBuildStart();

		try {
			await this.write();

			// Refresh pages opened while the initial build was running (no-op without a server)
			await this.#sendReload({ buildId: this.buildId });
		} catch (error) {
			// Already logged by `write()`; keep the server and watcher running so a fix triggers a rebuild, like `#rewatch`.
			this.eleventyServe.sendError({ error });
		}

		let initWatchBench = this.watcherBench.get("Start up --watch");
		initWatchBench.before();

		await this.startWatch();

		initWatchBench.after();

		this.watcherBench.finish("Watch");
	}

	// Renamed to close()
	async stopWatch() {
		return this.close();
	}

	async close() {
		// Prevent multiple invocations.
		if (this.#isStopping) {
			return this.#isStopping;
		}

		debug("Cleaning up chokidar and server instances, if they exist.");
		this.#isStopping = Promise.all([
			this.#incrementalColdStart?.close(),
			this.eleventyServe.close(),
			this.watcher?.close(),
			this.#passthroughCopyWatcher?.close(),
		]).then(() => {
			this.#isStopping = false;
		});

		return this.#isStopping;
	}

	/**
	 * Serve Eleventy on this port.
	 *
	 * @param {Number} port - The HTTP port to serve Eleventy from.
	 */
	async serve(port) {
		// Port is optional and in this case likely via --port on the command line
		// May defer to configuration API options `port` property
		return this.eleventyServe.serve(port);
	}

	/**
	 * Shows a help message including usage.
	 *
	 * @static
	 * @returns {string} - The help message.
	 */
	static getHelp() {
		return `Usage: eleventy
       eleventy --input=. --output=./_site
       eleventy --serve

Arguments:

     --version

     --input=.
       Input template files (default: \`.\`)

     --output=_site
       Write HTML output to this folder (default: \`_site\`)

     --serve
       Run web server on --port (default 8080) and watch them too

     --port
       Run the --serve web server on this port (default 8080)

     --watch
       Wait for files to change and automatically rewrite (no web server)

     --incremental
       Only build the files that have changed. Best with watch/serve.
       Build state is saved to \`.cache/buildawesome/\` and reused by the next run.

     --incremental=first.md,second.md
     --incremental=first.md --incremental=second.md
     --incremental=src/**/*.md
       Does not require watch/serve. Run an incremental build targeting one or more files
       (file paths or glob patterns).

     --ignore-initial
       Start without a build; build when files change. Works best with watch/serve/incremental.

     --formats=liquid,md
       Allow only certain template types (default: \`*\`)

     --quiet
       Don’t print all written files (off by default)

     --config=filename.js
       Change the config file path (default: \`auto\`, first of \`buildawesome.config.js\`, \`eleventy.config.js\`… found).
     --config=auto --config=myplugin.js
       Supports multiple to add additional files (plugins) to run in order.

     --pathprefix='/'
       Change all url template filters to use this subdirectory.

     --dryrun
       Don’t write any files. Useful in DEBUG mode, for example: \`DEBUG=Eleventy* npx @11ty/eleventy --dryrun\`

     --loader
       Set to "esm" to force ESM mode, "cjs" to force CommonJS mode, or "auto" (default) to infer it from package.json.

     --to=json
       Change the output to JSON (default: \`fs\`)

     --to=fs:templates
       Writes templates, skips passthrough copy

     --events-file=.events.ndjson
       Write build events as newline-delimited JSON to this file (off by default).
       Event types: build.start, passthrough, build.end, build.error

     --help`;
	}

	/**
	 * @deprecated since 1.0.1, use static getHelp() instead
	 */
	getHelp() {
		return Core.getHelp();
	}

	/* Removed methods */
	initWatch() {
		throw new Error(
			"#initWatch() was removed in v4. Use #startWatch() instead (initializes and starts the watcher)",
		);
	}
	getWatchedFiles() {
		throw new Error(
			"#getWatchedFiles() was removed in v4. Use #getWatchedTargets().targets instead.",
		);
	}
}

// Named export for backwards compatibility
export { Core as Eleventy };

/* Config */
export function defineConfig(callback) {
	return callback;
}

/* Templates */
export function defineTemplate(template) {
	return template;
}

/* Utils */
export { DynamicImport as ImportFile } from "./Util/Require.js";

// TODO(breaking) remove these and recommend folks use package level exports e.g. "@11ty/eleventy/plugins/i18n"

/* Plugins */
export { default as BundlePlugin } from "@11ty/eleventy-plugin-bundle";

// Eleventy*Plugin names are backwards-compatibility legacy names
export { RenderPlugin, RenderPlugin as EleventyRenderPlugin } from "./Plugins/RenderPlugin.js";
export { I18nPlugin, I18nPlugin as EleventyI18nPlugin } from "./Plugins/I18nPlugin.js";
export {
	HtmlBasePlugin,
	HtmlBasePlugin as EleventyHtmlBasePlugin,
} from "./Plugins/HtmlBasePlugin.js";
export { InputPathToUrlTransformPlugin } from "./Plugins/InputPathToUrl.js";
export { IdAttributePlugin } from "./Plugins/IdAttributePlugin.js";

export { PreserveClosingTagsPlugin } from "./Plugins/PreserveClosingTagsPlugin.js";

// Error messages for Removed plugins
export function EleventyServerlessBundlerPlugin() {
	throw new Error(
		"Following feedback from our Community Survey, low interest in this plugin prompted its removal from core v3.0 as we refocus on static sites. Learn more: https://v3.11ty.dev/docs/plugins/serverless/",
	);
}

export { EleventyServerlessBundlerPlugin as EleventyServerless };

export function EleventyEdgePlugin() {
	throw new Error(
		"Following feedback from our Community Survey, low interest in this plugin prompted its removal from core v3.0 as we refocus on static sites. Learn more: https://v3.11ty.dev/docs/plugins/edge/",
	);
}
