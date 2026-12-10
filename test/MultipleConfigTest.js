import test from "node:test";
import path from "node:path";

import TemplateConfig from "../src/TemplateConfig.js";
import defaultConfig from "../src/defaultConfig.js";

const STUBS = "./test/stubs-multiple-config";

test("Runs several config files in order, the later one winning", async (t) => {
	let templateCfg = new TemplateConfig(defaultConfig, [`${STUBS}/first.cjs`, `${STUBS}/second.cjs`]);
	await templateCfg.init();
	let cfg = templateCfg.getConfig();

	t.assert.strictEqual(cfg.globalData.first, "first");
	t.assert.strictEqual(cfg.globalData.second, "second");
	t.assert.strictEqual(cfg.globalData.both, "second");
	t.assert.strictEqual(cfg.markdownTemplateEngine, "liquid");
	t.assert.strictEqual(cfg.htmlTemplateEngine, "njk");
	t.assert.deepStrictEqual(templateCfg.getActiveConfigPaths(), [`${STUBS}/first.cjs`, `${STUBS}/second.cjs`]);
});

test("A missing config file in the list is an error", async (t) => {
	let templateCfg = new TemplateConfig(defaultConfig, [`${STUBS}/first.cjs`, `${STUBS}/missing.cjs`]);
	await t.assert.rejects(templateCfg.init(), {
		message: `A configuration file was specified but not found: ${STUBS}/missing.cjs`,
	});
});

test("`auto` runs the config file found by its default names, in its place in the list", async (t) => {
	let cwd = process.cwd();
	process.chdir(path.resolve(STUBS));
	try {
		let templateCfg = new TemplateConfig(defaultConfig, ["auto", "./second.cjs"]);
		await templateCfg.init();
		let cfg = templateCfg.getConfig();

		t.assert.deepStrictEqual(templateCfg.getActiveConfigPaths(), ["./buildawesome.config.cjs", "./second.cjs"]);
		t.assert.strictEqual(cfg.globalData.auto, "auto");
		t.assert.strictEqual(cfg.globalData.second, "second");
		// Watch resets on any default name, and on each file given
		t.assert.ok(templateCfg.getLocalProjectConfigFiles().includes("./eleventy.config.js"));
		t.assert.ok(templateCfg.getLocalProjectConfigFiles().includes("./second.cjs"));
	} finally {
		process.chdir(cwd);
	}
});

test("`auto` with no config file by a default name runs only the others", async (t) => {
	let templateCfg = new TemplateConfig(defaultConfig, ["auto", `${STUBS}/second.cjs`]);
	await templateCfg.init();

	t.assert.deepStrictEqual(templateCfg.getActiveConfigPaths(), [`${STUBS}/second.cjs`]);
	t.assert.strictEqual(templateCfg.getConfig().globalData.second, "second");
});

test("A config file listed twice runs once", async (t) => {
	let templateCfg = new TemplateConfig(defaultConfig, [`${STUBS}/second.cjs`, `${STUBS}/second.cjs`]);
	await templateCfg.init();

	t.assert.deepStrictEqual(templateCfg.getActiveConfigPaths(), [`${STUBS}/second.cjs`]);
});
