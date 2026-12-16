import esbuild from "esbuild";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

let VALID_TARGET_EXTENSIONS = [".js", ".cjs", ".mjs"];

// Adapter substitution happens for files in an `adapters` folder, ending with any of adapterSuffixes (first found wins)
function getAdapterReplacementPlugin(importMap = {}, adapterSuffixes = []) {
	return {
		name: "eleventyAdapterSubstitution",
		setup(build) {
			for (let { pattern, path: modulePath } of Object.values(importMap)) {
				build.onResolve({ filter: pattern }, (args) => {
					return {
						path: path.resolve(modulePath),
					};
				});
			}

			// File remapping convention
			build.onResolve({ filter: /.*/ }, (args) => {
				if (
					!path.isAbsolute(args.path) &&
					!args.path.startsWith("./") &&
					!args.path.startsWith("../")
				) {
					return;
				}
				if (args.resolveDir.includes(path.sep + "node_modules" + path.sep)) {
					return;
				}

				let extension = "." + args.path.split(".").pop();
				if (extension === "." || !VALID_TARGET_EXTENSIONS.includes(extension)) {
					return;
				}

				for (let suffix of adapterSuffixes) {
					let newPath = "" + args.path;
					if (!args.path.endsWith(suffix)) {
						// replace .js with e.g. .core.js
						// replace .cjs with e.g. .core.cjs
						// replace .mjs with e.g. .core.mjs
						newPath = newPath.slice(0, -1 * extension.length) + suffix;
					}

					let possiblePath = path.resolve(args.resolveDir, newPath);
					if (fs.existsSync(possiblePath)) {
						return {
							path: possiblePath,
						};
					}
				}
			});
		},
	};
}

function resolveScriptPath(filepath) {
	let p = fileURLToPath(import.meta.url);
	let dir = path.parse(p).dir;
	return path.resolve(dir, filepath);
}

function resolveModulePath(root, filepath) {
	return path.resolve(root, filepath);
}

// attempts to find both script and module
function resolveGeneric(root, filepath) {
	let script = resolveScriptPath(filepath);
	if (fs.existsSync(script)) {
		return script;
	}
	let modulepath = resolveModulePath(root, filepath);
	if (fs.existsSync(modulepath)) {
		return modulepath;
	}
	throw new Error(`Target file not found for: ${filepath} (root: ${root})`);
}

export default async function bundleClient(entryFile, outputFile, buildOptions = {}) {
	let originalEntry = entryFile;

	if (entryFile.startsWith("file://")) {
		// when import.meta.resolve’d upstream
		entryFile = fileURLToPath(entryFile);
	}

	let buildOpts = Object.assign(
		{
			name: `${originalEntry} (Eleventy Package Bundler)`,
			moduleRoot: path.resolve("."),
			importMap: {},
			external: [
				"chokidar", // always
				"parse5", // optional @11ty/posthtml-core parser, unused
				"fs",
				"node:fs",
				"node:crypto",
			],
			fileSystemMode: "consume",
			fsPath: undefined, // assigned via fileSystemMode (usually)
			adapterSuffixes: undefined,
			esbuild: {},
		},
		buildOptions,
	);

	buildOpts.banner ??= `/*! ${buildOpts.name} */`;

	let { moduleRoot, fileSystemMode, adapterSuffixes, fsPath, external, importMap } = buildOpts;

	if (fileSystemMode === "consume") {
		fsPath = resolveScriptPath("./shims/shim-consume-fs.js");
	} else if (fileSystemMode === "publish") {
		fsPath = resolveScriptPath("./shims/shim-fs.js");
	} else {
		fsPath = path.resolve(fsPath); // relative to working project dir
	}

	if (!fsPath) {
		throw new Error("Missing `fsPath` option.");
	}

	Object.assign(importMap, {
		// debug becomes noop
		debug: {
			pattern: /^debug$/,
			path: resolveGeneric(moduleRoot, "./shims/debug.js"),
		},
		"node:fs": {
			pattern: /^(node\:)?fs$/,
			path: fsPath,
		},
		"node:events": {
			pattern: /^(node\:)?events$/,
			path: resolveGeneric(moduleRoot, "./node_modules/events/events.js"),
		},
		"node:path": {
			pattern: /^(node\:)?path$/,
			path: resolveGeneric(moduleRoot, "./node_modules/path/path.js"),
		},
		// memfs falls back to `require("process")`
		process: {
			pattern: /^process(\/browser)?$/,
			path: resolveGeneric(moduleRoot, "./shims/process.js"),
		},
		"node:os": {
			pattern: /^(node\:)?os$/,
			path: resolveGeneric(moduleRoot, "./shims/os.js"),
		},
		// These are used by memfs (not Eleventy or Core)
		"node:assert": {
			pattern: /^(node\:)?assert$/,
			path: resolveModulePath(moduleRoot, "./node_modules/assert/build/assert.js"),
		},
		"node:stream": {
			pattern: /^(node\:)?stream$/,
			path: resolveGeneric(moduleRoot, "./shims/stream.js"),
		},
		"node:buffer": {
			pattern: /^(node\:)?buffer$/,
			path: resolveGeneric(moduleRoot, "./node_modules/buffer/index.js"),
		},
		// Used by tinyglobby
		"node:url": {
			pattern: /^(node\:)?url$/,
			path: resolveGeneric(moduleRoot, "./shims/shim-url.js"),
		},
		"node:module": {
			pattern: /^(node\:)?module$/,
			path: resolveGeneric(moduleRoot, "./shims/shim-module.js"),
		},
	});

	let options = Object.assign(
		{
			entryPoints: [entryFile],
			bundle: true,
			platform: "browser", // "node",
			format: "esm",

			treeShaking: true,

			minify: false,
			keepNames: true,

			external,
			plugins: [getAdapterReplacementPlugin(importMap, adapterSuffixes)],
			banner: {
				js: buildOpts.banner,
			},
			metafile: true,
			outfile: outputFile,
		},
		buildOptions.esbuild,
	);

	return esbuild.build(options);
}
