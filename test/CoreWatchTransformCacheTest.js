import test, { describe } from "node:test";
import fs from "node:fs";
import path from "node:path";
import Eleventy, { InputPathToUrlTransformPlugin } from "../src/Core.js";
import { DATA_MAP_EVENT } from "../src/Data/DataSourceLocation.js";

const FLAG = "INTERNAL_DATA_LOCATION_MAPPING";

function createProject(name) {
  let dir = `test/_generated/transform-cache/${name}`;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "_includes"), { recursive: true });
  fs.writeFileSync(path.join(dir, "eleventy.config.js"), "export default function($config) {};");
  fs.writeFileSync(path.join(dir, "_includes/layout.njk"), "<html><body>{{ content | safe }}</body></html>");
  fs.writeFileSync(path.join(dir, "first.njk"), "---\nlayout: layout.njk\ntitle: First\n---\n<h1>{{ title }}</h1>");
  fs.writeFileSync(path.join(dir, "second.njk"), "---\nlayout: layout.njk\ntitle: Second\n---\n<h1>{{ title }}</h1>");
  return dir;
}

async function getWatchInstance(dir, config, input = dir) {
  let transformed = [];
  let maps = [];
  let elev = new Eleventy(input, `${dir}/_site`, {
    configPath: `${dir}/eleventy.config.js`,
    config($config) {
      $config.addTransform("record", function (content) {
        transformed.push(this.page.url);
        return content;
      });
      config?.($config, { maps });
    },
  });
  elev.disableLogger();
  elev.setRunMode("serve");
  await elev.init();
  await elev.write();

  let events = [];
  elev.watcher = { watchTargets() {}, close() {} };
  elev.startWatch = async () => {};
  elev.eleventyServe.reload = async (event) => {
    events.push(event);
  };
  elev.eleventyServe.sendError = ({ error }) => {
    throw error;
  };

  return { elev, events, transformed, maps };
}

test.after(() => {
  fs.rmSync("test/_generated/transform-cache", { recursive: true, force: true });
});

describe("Watch transform cache", { concurrency: true }, () => {
  test("A page whose content didn’t change runs no transforms", async (t) => {
    let dir = createProject("unchanged");
    let { elev, events, transformed } = await getWatchInstance(dir);
    t.assert.deepStrictEqual(transformed.sort(), ["/first/", "/second/"]);

    transformed.length = 0;
    fs.writeFileSync(path.join(dir, "first.njk"), "---\nlayout: layout.njk\ntitle: Changed\n---\n<h1>{{ title }}</h1>");
    await elev.triggerWatchRunForPath(`./${dir}/first.njk`);

    t.assert.deepStrictEqual(transformed, ["/first/"]);
    // The reused output is the same, so the dev server doesn’t reload it
    t.assert.deepStrictEqual(events[0].build.templates.map(({ url }) => url), ["/first/"]);
    t.assert.strictEqual(
      fs.readFileSync(path.join(dir, "_site/second/index.html"), "utf8"),
      "<html><body><h1>Second</h1></body></html>",
    );
  });

  test("A changed watched image clears the cache", async (t) => {
    let dir = createProject("image");
    fs.writeFileSync(path.join(dir, "photo.jpg"), "one");
    let { elev, transformed } = await getWatchInstance(dir, ($config) => {
      $config.addWatchTarget(`${dir}/photo.jpg`);
    });

    transformed.length = 0;
    fs.writeFileSync(path.join(dir, "photo.jpg"), "two");
    await elev.triggerWatchRunForPath(`./${dir}/photo.jpg`);

    t.assert.deepStrictEqual(transformed.sort(), ["/first/", "/second/"]);
  });

  test("Global data outside of the input directory keeps the cache", async (t) => {
    let dir = `test/_generated/transform-cache/data-outside`;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "_data"));
    fs.writeFileSync(path.join(dir, "eleventy.config.js"), `export const config = { dir: { data: "../_data" } };`);
    fs.writeFileSync(path.join(dir, "_data/site.json"), JSON.stringify({ title: "First" }));
    fs.writeFileSync(path.join(dir, "src/uses-data.njk"), "{{ site.title }}");
    fs.writeFileSync(path.join(dir, "src/static.njk"), "Static");

    let { elev, transformed } = await getWatchInstance(
      dir,
      ($config) => $config.addExperimentalBehavior(FLAG),
      `${dir}/src`,
    );

    transformed.length = 0;
    fs.writeFileSync(path.join(dir, "_data/site.json"), JSON.stringify({ title: "Second" }));
    await elev.triggerWatchRunForPath(`./${dir}/_data/site.json`);
    // The data map render runs transforms too
    t.assert.deepStrictEqual(new Set(transformed), new Set(["/uses-data/"]));

    transformed.length = 0;
    fs.writeFileSync(path.join(dir, "_data/site.$editable.json"), JSON.stringify({ title: "Third" }));
    await elev.triggerWatchRunForPath(`./${dir}/_data/site.$editable.json`);
    // The data map render runs transforms too
    t.assert.deepStrictEqual(new Set(transformed), new Set(["/uses-data/"]));
    t.assert.strictEqual(fs.readFileSync(path.join(dir, "_site/uses-data/index.html"), "utf8"), "Third");
  });

  test("A changed URL of another page runs transforms again", async (t) => {
    let dir = createProject("urls");
    fs.writeFileSync(path.join(dir, "a.md"), "A");
    fs.writeFileSync(path.join(dir, "b.md"), "[A](./a.md)");
    let { elev } = await getWatchInstance(dir, ($config) => {
      $config.addPlugin(InputPathToUrlTransformPlugin);
    });
    t.assert.match(fs.readFileSync(path.join(dir, "_site/b/index.html"), "utf8"), /href="\/a\/"/);

    fs.writeFileSync(path.join(dir, "a.md"), "---\npermalink: /moved/\n---\nA");
    await elev.triggerWatchRunForPath(`./${dir}/a.md`);

    t.assert.match(fs.readFileSync(path.join(dir, "_site/b/index.html"), "utf8"), /href="\/moved\/"/);
  });

  test("A config reset clears the cache", async (t) => {
    let dir = createProject("config");
    let { elev } = await getWatchInstance(dir);
    t.assert.strictEqual(elev.eleventyConfig.transformCache.size > 0, true);

    let { transformCache } = elev.eleventyConfig;
    await elev.resetConfig();
    t.assert.strictEqual(transformCache.size, 0);
  });

  test("A changed bundle runs transforms again", async (t) => {
    let dir = createProject("bundle");
    fs.writeFileSync(
      path.join(dir, "_includes/layout.njk"),
      "<style>{% getBundle \"css\" %}</style>{{ content | safe }}",
    );
    fs.writeFileSync(path.join(dir, "first.njk"), "---\nlayout: layout.njk\n---\n{% css %}a{}{% endcss %}");
    fs.writeFileSync(path.join(dir, "eleventy.config.js"), "export default function($config) { $config.addBundle(\"css\"); };");
    let { elev } = await getWatchInstance(dir);

    fs.writeFileSync(path.join(dir, "first.njk"), "---\nlayout: layout.njk\n---\n{% css %}b{}{% endcss %}");
    await elev.triggerWatchRunForPath(`./${dir}/first.njk`);

    t.assert.strictEqual(fs.readFileSync(path.join(dir, "_site/first/index.html"), "utf8"), "<style>b{}</style>");
  });

  test("The data map of a cached page is reused when its transforms add to a bundle", async (t) => {
    let dir = createProject("data-map-bundle");
    fs.writeFileSync(
      path.join(dir, "_includes/layout.njk"),
      "{{ content | safe }}<style>{% getBundle \"css\" %}</style>",
    );
    let config = ($config) => {
      $config.addBundle("css", { delayed: true });
      $config.addExperimentalBehavior(FLAG);
      $config.on(DATA_MAP_EVENT, () => {});
      $config.htmlTransformer.addPosthtmlPlugin("html", (context) => (tree) => {
        $config.getBundleManagers().css.addToPage(context.url, "h1{}");
        return tree;
      });
    };
    globalThis.__dataMapBundleConfig = config;
    fs.writeFileSync(
      path.join(dir, "eleventy.config.js"),
      "export default function($config) { globalThis.__dataMapBundleConfig($config); };",
    );
    let { elev, transformed } = await getWatchInstance(dir);

    transformed.length = 0;
    fs.writeFileSync(path.join(dir, "first.njk"), "---\nlayout: layout.njk\ntitle: Changed\n---\n<h1>{{ title }}</h1>");
    await elev.triggerWatchRunForPath(`./${dir}/first.njk`);

    t.assert.deepStrictEqual(transformed, ["/first/", "/first/"]);
    t.assert.match(fs.readFileSync(path.join(dir, "_site/second/index.html"), "utf8"), /<style>h1\{\}<\/style>/);
  });

  test("The data map is reused when unchanged and rendered again when changed", async (t) => {
    let dir = createProject("data-map");
    let { elev, maps, transformed } = await getWatchInstance(dir, ($config, { maps }) => {
      $config.addExperimentalBehavior(FLAG);
      $config.on(DATA_MAP_EVENT, ({ url, content }) => {
        maps.push({ url, content });
      });
    });
    let initial = Object.fromEntries(maps.map(({ url, content }) => [url, content]));

    maps.length = 0;
    transformed.length = 0;
    fs.writeFileSync(path.join(dir, "first.njk"), "---\nlayout: layout.njk\ntitle: Changed\n---\n<h1>{{ title }}</h1>");
    await elev.triggerWatchRunForPath(`./${dir}/first.njk`);

    // Changed page: a normal and a data map render
    t.assert.deepStrictEqual(transformed, ["/first/", "/first/"]);

    let second = maps.filter(({ url }) => url === "/second/").pop();
    t.assert.strictEqual(second.content, initial["/second/"]);
    let first = maps.find(({ url }) => url === "/first/");
    t.assert.notStrictEqual(first.content, initial["/first/"]);
    // Markers hold the value’s length, not the value
    t.assert.match(first.content, /::title::7::/);
  });
});
