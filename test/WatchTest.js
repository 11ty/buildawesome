import test from "node:test";
import TemplateConfig from "../src/TemplateConfig.js";
import { Watch } from "../src/Watch.js";

async function getConfig(callback) {
  let config = new TemplateConfig(null, false);
  callback?.(config.userConfig);
  await config.init();
  return config;
}

test("Default chokidar config has no ignores", async (t) => {
  let watch = new Watch(await getConfig());
  t.assert.deepStrictEqual(watch.getChokidarConfig().ignored, []);
});

test("User `ignored` is normalized to an array", async (t) => {
  let ignoreFn = () => false;

  let config = await getConfig((userConfig) => userConfig.setChokidarConfig({ ignored: "**/*.log" }));
  t.assert.deepStrictEqual(new Watch(config).getChokidarConfig().ignored, ["**/*.log"]);

  config = await getConfig((userConfig) =>
    userConfig.setChokidarConfig({ ignored: [/\.tmp$/, ignoreFn] }),
  );
  t.assert.deepStrictEqual(new Watch(config).getChokidarConfig().ignored, [/\.tmp$/, ignoreFn]);
});

test("awaitWriteFinish defaults on, can be turned off, and user config wins", async (t) => {
  let config = await getConfig();
  t.assert.deepStrictEqual(new Watch(config).getChokidarConfig().awaitWriteFinish, {
    stabilityThreshold: 150,
    pollInterval: 25,
  });
  t.assert.strictEqual(
    new Watch(config, { awaitWriteFinish: false }).getChokidarConfig().awaitWriteFinish,
    false,
  );

  config = await getConfig((userConfig) =>
    userConfig.setChokidarConfig({ awaitWriteFinish: { stabilityThreshold: 50 } }),
  );
  t.assert.deepStrictEqual(
    new Watch(config, { awaitWriteFinish: false }).getChokidarConfig().awaitWriteFinish,
    { stabilityThreshold: 50 },
  );
});

test("watchTargets accepts a Set", (t) => {
  let watch = new Watch(new TemplateConfig());
  t.assert.doesNotThrow(() => watch.watchTargets(new Set(["./_site/**/*.css"])));
});

test("reset keeps listeners on the new watcher", async (t) => {
  let watch = new Watch(await getConfig());
  await watch.start();
  t.after(() => watch.close());

  let added = [];
  watch.on("add", (path) => added.push(path));

  await watch.reset([], ["ignored.txt"]);
  watch.emit("add", "kept.txt");

  t.assert.deepStrictEqual(added, ["kept.txt"]);
});
