import { relative, resolve } from "node:path";

import { TemplatePath } from "@11ty/eleventy-utils";

import GlobalDependencyMap from "./GlobalDependencyMap.js";
import WatchQueue from "./WatchQueue.js";
import JavaScriptDependencies from "./Util/JavaScriptDependencies.js";
import PathNormalizer from "./Util/PathNormalizer.js";
import { IncrementalState } from "./Util/IncrementalState.js";
import { ProjectSingleton } from "./Util/ProjectSingleton.js";
import { createDebug } from "./Util/DebugLogUtil.js";
import { SIDECAR_SUFFIX } from "./Data/Editable.js";

const debug = createDebug("IncrementalColdStart");

// A change to any of these (or to configuration) needs a full build
const LOCKFILES = [
	"package-lock.json",
	"npm-shrinkwrap.json",
	"pnpm-lock.yaml",
	"yarn.lock",
	"bun.lock",
	"bun.lockb",
];

// Set by Eleventy itself, compared via the settings instead
const OWN_ENV_KEYS = new Set(
	["VERSION", "ROOT", "SOURCE", "RUN_MODE"].flatMap((key) => [
		`ELEVENTY_${key}`,
		`BUILDAWESOME_${key}`,
	]),
);

// With `--incremental`, build state persists between processes (cold start), Issue #4475
export class IncrementalColdStart {
	#core;
	/** @type {IncrementalState|undefined} */
	#store;
	/** @type {object|undefined} Input file scan for the persisted state */
	#files;
	/** @type {object|undefined} Scan of the files that need a full build when they change */
	#keyFiles;
	/** @type {Array<string>|undefined} */
	#keyPaths;
	/** @type {Set<string>} Changed files built since the last save, for their JavaScript dependencies */
	#sessionQueue = new Set();
	#needsSave = false;
	#needsFullJavaScriptDependencies = false;
	#isBuildRunning = false;
	/** @type {number|undefined} Modified time of the state file when this process last read or wrote it */
	#knownModifiedTime;
	/** @type {ProjectSingleton|undefined} */
	#singleton;
	/** @type {Set<string>|undefined} */
	#nonTemplateJavaScriptDependencies;

	constructor(core) {
		this.#core = core;
	}

	static #normalizePath(path) {
		return WatchQueue.normalizePath(PathNormalizer.fullNormalization(path));
	}

	isEnabledFor(to) {
		let core = this.#core;
		return (
			Boolean(IncrementalState.directory) &&
			core.config?.features?.incrementalDiskCache !== false &&
			to === "fs" &&
			core.isIncremental &&
			!core.isDryRun
		);
	}

	// Modules used by configuration or data files, known from restored state before the watcher finds them
	get nonTemplateJavaScriptDependencies() {
		return this.#nonTemplateJavaScriptDependencies;
	}

	resetConfig() {
		this.#keyPaths = undefined;
	}

	get #stateStore() {
		if (!this.#store) {
			let { directories } = this.#core;
			this.#store = new IncrementalState(
				IncrementalState.getFilePath(directories.input, directories.output),
			);
		}
		return this.#store;
	}

	#getSettings() {
		let core = this.#core;
		let env = {};
		for (let name of Object.keys(process.env).sort()) {
			if (
				name === "NODE_ENV" ||
				((name.startsWith("ELEVENTY_") || name.startsWith("BUILDAWESOME_")) &&
					!OWN_ENV_KEYS.has(name))
			) {
				env[name] = process.env[name];
			}
		}

		return {
			version: core.constructor.getVersion(),
			// The same folder used from another OS (e.g. WSL or Docker) has different paths
			platform: process.platform,
			runMode: core.runMode,
			source: core.source,
			root: TemplatePath.getWorkingDir(),
			directories: core.directories.getUserspaceInstance(),
			pathPrefix: core.config.pathPrefix,
			templateFormats: core.templateFormats.getTemplateFormats(),
			env,
		};
	}

	// Configuration, its JavaScript dependencies and those of data files, ignore files, package.json and lockfiles
	async #getKeyPaths() {
		if (!this.#keyPaths) {
			let core = this.#core;
			let configPaths = core.eleventyConfig.getActiveConfigPaths();
			let dataFiles = [
				...(core.templateData.getWatchPathCache() ?? []),
				...(await core.eleventyFiles.getWatcherTemplateJavaScriptDataFiles()),
			];
			let paths = [
				...configPaths,
				...(await JavaScriptDependencies.getDependencies([...configPaths, ...dataFiles])),
				...core.eleventyFiles.getIgnoreFiles(),
				...LOCKFILES,
			];
			if (core.projectPackageJsonPath) {
				paths.push(relative(TemplatePath.getWorkingDir(), core.projectPackageJsonPath));
			}
			this.#keyPaths = Array.from(
				new Set(paths.map((path) => IncrementalColdStart.#normalizePath(path))),
			);
		}
		return this.#keyPaths;
	}

	// Templates, data files (including ones no template uses yet) and every file in the dependency graph
	async #getInputPaths() {
		let core = this.#core;
		let paths = new Set();
		for (let path of await core.eleventyFiles.getFiles()) {
			paths.add(IncrementalColdStart.#normalizePath(path));
		}

		let templateData = core.eleventyFiles.templateData;
		let dataGlobs = [
			...core.eleventyFiles.getGlobWatcherTemplateDataFiles(),
			...templateData.getGlobalDataGlob(),
			...(templateData.sidecars.isEnabled()
				? [templateData._getGlobalDataGlobByExtension(SIDECAR_SUFFIX.slice(1))]
				: []),
		];
		let dataFiles = await core.fileSystemSearch.search("incremental-state-data", dataGlobs, {
			ignore: core.eleventyFiles.uniqueIgnores,
		});
		for (let path of dataFiles) {
			paths.add(IncrementalColdStart.#normalizePath(path));
		}

		for (let node of core.eleventyConfig.usesGraph.map.nodes.keys()) {
			if (!GlobalDependencyMap.isCollection(node)) {
				paths.add(IncrementalColdStart.#normalizePath(node));
			}
		}

		return paths;
	}

	// Outside of watch/serve these edges aren’t otherwise recorded
	async #addJavaScriptDependenciesToGraph(onlyPaths) {
		let core = this.#core;
		let uses = core.eleventyConfig.usesGraph;
		let files = [...(await core.eleventyFiles.getFiles()), ...uses.getLayouts()];
		if (onlyPaths) {
			let only = new Set(onlyPaths);
			files = files.filter((file) => only.has(IncrementalColdStart.#normalizePath(file)));
		}

		for (let file of files) {
			if (await core.extensionMap.shouldSpiderJavaScriptDependencies(file)) {
				uses.addDependency(file, await JavaScriptDependencies.getDependencies([file]));
			}
		}
	}

	// Returns true when a previous process’s state is usable: its changed files are then queued
	async #restore() {
		let state = this.#stateStore.read();
		if (!state) {
			return false;
		}

		if (JSON.stringify(state.settings) !== JSON.stringify(this.#getSettings())) {
			debug("Incremental state is for different settings, running a full build.");
			return false;
		}

		let keyFiles = IncrementalState.scan(Object.keys(state.keyFiles), state.keyFiles);
		let changedKeyFiles = IncrementalState.getChangedFiles(state.keyFiles, keyFiles);
		if (changedKeyFiles.length > 0) {
			debug("Changed since the incremental state, running a full build: %o", changedKeyFiles);
			return false;
		}

		let core = this.#core;
		let uses = core.eleventyConfig.usesGraph;
		uses.restore(state.graph);
		uses.setHasAllTemplateDependencies(true);

		// Unchanged key files include every module configuration and data files use, so other changed modules are template-only
		this.#nonTemplateJavaScriptDependencies = new Set(
			Object.keys(state.keyFiles).map((path) => PathNormalizer.fullNormalization(path)),
		);

		let inputPaths = await this.#getInputPaths();
		let files = IncrementalState.scan(
			new Set([...inputPaths, ...Object.keys(state.files)]),
			state.files,
		);
		let changed = new Set(IncrementalState.getChangedFiles(state.files, files));

		// Deleted or changed outside of the build, e.g. a cleaned output directory
		for (let [inputPath, outputs] of Object.entries(state.outputs)) {
			for (let [outputPath, before] of Object.entries(outputs)) {
				let after = IncrementalState.statFile(outputPath);
				if (
					after?.size !== before.size ||
					after?.mtimeMs !== before.mtimeMs ||
					after?.ctimeMs !== before.ctimeMs
				) {
					changed.add(inputPath);
					break;
				}
			}
		}

		if (core.eleventyConfig.isWatchOrServe()) {
			for (let [outputPath, contentHash] of Object.entries(state.outputHashes)) {
				core.outputHashes.set(outputPath, contentHash);
			}
		}

		this.#files = files;
		this.#keyFiles = keyFiles;
		core.watchQueue.setActiveQueue(Array.from(changed));
		// For more than one build in the same process (programmatic API)
		core.watchTargets.clearImportCacheFor(core.watchQueue.getActiveQueue());

		debug(
			"Restored incremental state from %o, changed files: %o",
			this.#stateStore.filePath,
			Array.from(changed),
		);
		core.logger.forceLog(
			`Restored from incremental cache${changed.size > 0 ? ` (change${changed.size === 1 ? "" : "s"} found)` : ""}. Build starting…`,
		);
		return true;
	}

	// Error state: a failed build may not have recorded all of its dependencies, so the next start runs a full build
	#discard() {
		this.#stateStore.delete();
		this.#files = undefined;
		this.#sessionQueue.clear();
		this.#needsSave = false;
	}

	// Another process building the same project (e.g. a server left running) saves state in place of this one
	async #warnAboutOtherProcess() {
		let core = this.#core;
		this.#singleton = new ProjectSingleton(
			resolve(this.#stateStore.filePath),
			IncrementalState.directory,
		);
		let other = await this.#singleton.open({ pid: process.pid, runMode: core.runMode });
		if (other) {
			core.logger.forceWarn(
				`Careful: another process (${other.runMode}, pid ${other.pid}) is running in this project.`,
			);
		}
	}

	async close() {
		await this.flush();
		await this.#singleton?.close();
		this.#singleton = undefined;
	}

	// One-off builds save when they finish, watch/serve when they close
	async flush() {
		if (!this.#needsSave || this.#isBuildRunning) {
			return;
		}

		try {
			await this.#save();
		} catch (error) {
			this.#discard();
			this.#core.errorHandler.warn(error, "Problem saving incremental build state");
		}
	}

	async #save() {
		let core = this.#core;
		let uses = core.eleventyConfig.usesGraph;
		// Without a successful full build since the last error, there is nothing safe to save
		if (!uses.hasAllTemplateDependencies) {
			this.#discard();
			return;
		}

		// A newer change, or templates deferred to the next build: the previous state stands
		if (core.watchQueue.getPendingQueue().length > 0 || core.writer._secondOrderQueue?.size > 0) {
			return;
		}

		// Saved by another process for the same project since (e.g. a second server): keep its state
		if (this.#stateStore.getModifiedTime() !== this.#knownModifiedTime) {
			debug("Incremental state was saved by another process, not saving.");
			this.#needsSave = false;
			return;
		}

		await this.#addJavaScriptDependenciesToGraph(
			this.#needsFullJavaScriptDependencies ? undefined : Array.from(this.#sessionQueue),
		);

		// Changed files were scanned when their build started, new files (e.g. a new include) now
		let previous = this.#files ?? {};
		let files = {};
		for (let path of await this.#getInputPaths()) {
			files[path] = previous[path] ?? IncrementalState.scanFile(path);
		}

		let outputs = {};
		let outputHashes = {};
		for (let entry of core.writer.templateMap.getMap()) {
			for (let page of entry._pages ?? []) {
				// Not written, e.g. a template whose `compile` returns nothing (a CSS partial)
				let stat =
					typeof page.outputPath === "string" && IncrementalState.statFile(page.outputPath);
				if (!stat) {
					continue;
				}
				(outputs[entry.inputPath] ??= {})[page.outputPath] = stat;
				let contentHash = core.outputHashes.get(page.outputPath);
				if (contentHash) {
					outputHashes[page.outputPath] = contentHash;
				}
			}
		}

		let keyFiles = IncrementalState.scan(await this.#getKeyPaths(), this.#keyFiles);

		this.#stateStore.write({
			settings: this.#getSettings(),
			keyFiles,
			files,
			outputs,
			outputHashes,
			graph: uses.map,
		});
		this.#knownModifiedTime = this.#stateStore.getModifiedTime();
		this.#files = files;
		this.#keyFiles = keyFiles;
		this.#sessionQueue.clear();
		this.#needsSave = false;
		this.#needsFullJavaScriptDependencies = false;
	}

	// Wraps one build: restores state before the first one, and saves (or queues a save) after it
	async run(options, executeBuild) {
		let core = this.#core;

		let isColdStart = false;
		if (core.buildCount === 0) {
			this.#knownModifiedTime = this.#stateStore.getModifiedTime();
			await this.#warnAboutOtherProcess();
		}
		if (
			core.buildCount === 0 &&
			core.isRunInitialBuild &&
			!options.forceFullBuild &&
			!core.programmaticApiIncrementalFile
		) {
			try {
				isColdStart = await this.#restore();
			} catch (error) {
				debug("Unusable incremental state, running a full build: %o", error);
				core.eleventyConfig.usesGraph.reset();
				core.watchQueue.finishBuild();
				this.#discard();
			}
		}

		// Scanned before the build, so an edit made during it is found next time
		if (!this.#files) {
			this.#files = IncrementalState.scan(await this.#getInputPaths());
			this.#needsFullJavaScriptDependencies = true;
		}
		let queue = core.watchQueue.getActiveQueue();
		for (let path of queue) {
			this.#files[path] = IncrementalState.scanFile(path, this.#files[path]);
		}

		core.isColdStartIncrementalBuild = isColdStart;
		this.#isBuildRunning = true;
		try {
			let result = await executeBuild();
			this.#isBuildRunning = false;

			for (let path of queue) {
				this.#sessionQueue.add(path);
			}
			this.#needsSave = true;
			if (!core.eleventyConfig.isWatchOrServe()) {
				await this.close();
			}

			return result;
		} catch (error) {
			this.#discard();
			if (!core.eleventyConfig.isWatchOrServe()) {
				await this.close();
			}
			throw error;
		} finally {
			this.#isBuildRunning = false;
			core.isColdStartIncrementalBuild = false;
			if (isColdStart) {
				core.watchQueue.finishBuild();
			}
		}
	}
}
