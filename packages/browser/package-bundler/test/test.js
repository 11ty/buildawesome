import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import bundlePackage from "../package-bundler.js";

const OUTPUT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "package-bundler-test-"));

// Shims resolve polyfills from node_modules, hoisted to the repository root.
const MODULE_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

after(() => {
	fs.rmSync(OUTPUT_DIR, { recursive: true, force: true });
});

function getStubPath(stub) {
	return fileURLToPath(new URL(`./stubs/${stub}`, import.meta.url));
}

async function bundleAndImport(stub, outputName, options = {}, entry = getStubPath(stub)) {
	let outputFile = path.join(OUTPUT_DIR, outputName);
	await bundlePackage(entry, outputFile, {
		moduleRoot: MODULE_ROOT,
		...options,
	});
	return import(pathToFileURL(outputFile));
}

test("Default behavior (no adapters)", async () => {
	let { originalModule } = await bundleAndImport("module.js", "output0.js");
	assert.equal(typeof originalModule, "function");
});

test("No adapters", async () => {
	let { originalModule } = await bundleAndImport("module.js", "output1.js", {
		adapterSuffixes: [],
	});
	assert.equal(typeof originalModule, "function");
});

test("One adapter", async () => {
	let { adaptedModule } = await bundleAndImport("module.js", "output2.js", {
		adapterSuffixes: [".adapter.js"],
	});
	assert.equal(typeof adaptedModule, "function");
});

test("One adapter (core)", async () => {
	let { adaptedCoreModule } = await bundleAndImport("module.js", "output2b.js", {
		adapterSuffixes: [".core.adapter.js"],
	});
	assert.equal(typeof adaptedCoreModule, "function");
});

test("One adapter (relative entry)", async () => {
	let entry = `./${path.relative(".", getStubPath("module.js"))}`;
	let { adaptedModule } = await bundleAndImport(
		"module.js",
		"output2c.js",
		{ adapterSuffixes: [".adapter.js"] },
		entry,
	);
	assert.equal(typeof adaptedModule, "function");
});

test("One adapter (file URL entry)", async () => {
	let entry = new URL("./stubs/module.js", import.meta.url).href;
	let { adaptedModule } = await bundleAndImport(
		"module.js",
		"output2d.js",
		{ adapterSuffixes: [".adapter.js"] },
		entry,
	);
	assert.equal(typeof adaptedModule, "function");
});

test("Two adapters", async () => {
	let { adaptedCoreModule } = await bundleAndImport("module.js", "output3.js", {
		adapterSuffixes: [".core.adapter.js", ".adapter.js"],
	});
	assert.equal(typeof adaptedCoreModule, "function");
});

test("Two adapters (reversed order)", async () => {
	let { adaptedModule } = await bundleAndImport("module.js", "output4.js", {
		adapterSuffixes: [".adapter.js", ".core.adapter.js"],
	});
	assert.equal(typeof adaptedModule, "function");
});

test("tinyglobby uses node:url", async () => {
	let mod = await bundleAndImport("tinyglobby.js", "output-tinyglobby.js");
	assert.equal(typeof mod.glob, "function");
	assert.equal(typeof mod.globSync, "function");
});

test("memfs uses Buffer", async () => {
	let { memfs } = await bundleAndImport("memfs.js", "output-memfs.js");
	assert.equal(typeof memfs, "function");
});

test("Adapter suffixes support cjs extensions", async () => {
	let mod = await bundleAndImport("commonjs.cjs", "output-cjs.js", {
		adapterSuffixes: [".adapter.cjs"],
	});
	assert.equal(typeof mod.default.originalModule, "undefined");
	assert.equal(typeof mod.default.adaptedModule, "function");
});

test("Adapter suffixes support mjs extensions", async () => {
	let { originalModule, adaptedModule } = await bundleAndImport("esm.mjs", "output-esm.js", {
		adapterSuffixes: [".adapter.mjs"],
	});
	assert.equal(typeof originalModule, "undefined");
	assert.equal(typeof adaptedModule, "function");
});
