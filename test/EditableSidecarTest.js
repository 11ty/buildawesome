import test from "node:test";
import fs from "node:fs";

import Eleventy from "../src/Core.js";
import { DATA_MAP_EVENT } from "../src/Data/DataSourceLocation.js";
import { EDITING_FLAG, SIDECAR_FLAG } from "../src/Data/Editable.js";

const DIR = "test/stubs-editable-sidecar";

test.after(() => {
  fs.rmSync(`${DIR}/_site`, { recursive: true, force: true });
});

function getEleventy(flags, callback) {
  let elev = new Eleventy(DIR, `${DIR}/_site`, {
    config(eleventyConfig) {
      for (let flag of flags) {
        eleventyConfig.addExperimentalBehavior(flag);
      }
      eleventyConfig.addFilter("editableKeys", function () {
        return Object.keys(this.ctx.$editable || {}).join(",");
      });
      eleventyConfig.addTemplate(
        "posts/one.njk",
        `---
title: Original
tags: [a, b]
seo:
  title: Original title
  description: Original description
$editable:
  title: {}
---
{{ title }}|{{ tags | join(",") }}|{{ seo.title }}|{{ seo.description }}|{{ "" | editableKeys }}`,
      );
      callback?.(eleventyConfig);
    },
  });
  elev.disableLogger();
  return elev;
}

test("A sidecar patches front matter: lists and values replace, objects merge", async (t) => {
  let [result] = await getEleventy([EDITING_FLAG]).toJSON();
  // Its `tags` replace front matter’s, and still add to the folder’s
  t.assert.strictEqual(result.content.trim(), "Edited|posts,edited|Original title|Edited description|title,seo.description");
});

test("A sidecar is ignored without its experimental behavior", async (t) => {
  let [result] = await getEleventy([]).toJSON();
  t.assert.strictEqual(result.content.trim(), "Original|posts,a,b|Original title|Original description|title");
});

test("A sidecar is applied with only its own experimental behavior, without live editing", async (t) => {
  let [result] = await getEleventy([SIDECAR_FLAG]).toJSON();
  t.assert.strictEqual(result.content.trim(), "Edited|posts,edited|Original title|Edited description|title,seo.description");
});

test("The data map credits each value to the file it came from", async (t) => {
  let maps = {};
  let elev = getEleventy([EDITING_FLAG], (eleventyConfig) => {
    eleventyConfig.on(DATA_MAP_EVENT, ({ url, content }) => {
      maps[url] = content;
    });
  });
  await elev.write();

  let map = maps["/posts/one/"];
  t.assert.match(map, /\{via::test\/stubs-editable-sidecar\/posts\/one\.\$editable\.json::title::/);
  t.assert.match(map, /\{via::test\/stubs-editable-sidecar\/posts\/one\.\$editable\.json::seo\.description::/);
  t.assert.match(map, /\{via::test\/stubs-editable-sidecar\/posts\/one\.njk::seo\.title::/);
});

test("A sidecar’s templateEngineOverride renders an edited Markdown body as plain Markdown", async (t) => {
  let elev = getEleventy([EDITING_FLAG], (eleventyConfig) => {
    eleventyConfig.addTemplate("posts/raw.md", "---\ntitle: Raw\n---\n{{ title }}");
  });
  let results = await elev.toJSON();
  let raw = results.find(({ inputPath }) => inputPath.endsWith("raw.md"));
  t.assert.strictEqual(raw.content.trim(), "<p>{{ title }}</p>");
});

function getSharedEleventy(flags, callback) {
  return getEleventy(flags, (eleventyConfig) => {
    eleventyConfig.addTemplate("_includes/base.njk", "---\nfooter: Original footer\n---\n{{ content | safe }}|{{ footer }}");
    eleventyConfig.addTemplate(
      "posts/shared.njk",
      "---\nlayout: base.njk\n---\n{{ metadata.title }}|{{ metadata.author }}|{{ section }}",
    );
    callback?.(eleventyConfig);
  });
}

test("Global, directory and layout data are each patched by their own sidecar", async (t) => {
  let results = await getSharedEleventy([EDITING_FLAG], (eleventyConfig) => {
    eleventyConfig.addTemplate("other.njk", "{{ metadata.title }}");
  }).toJSON();
  let shared = results.find(({ inputPath }) => inputPath.endsWith("shared.njk"));
  t.assert.strictEqual(shared.content.trim(), "Edited site|Zach|Edited blog|Edited footer");
  // Every page using the data has the edit, not only one
  let other = results.find(({ inputPath }) => inputPath.endsWith("other.njk"));
  t.assert.strictEqual(other.content.trim(), "Edited site");
});

test("Shared sidecars are ignored without the experimental behavior", async (t) => {
  let results = await getSharedEleventy([]).toJSON();
  let shared = results.find(({ inputPath }) => inputPath.endsWith("shared.njk"));
  t.assert.strictEqual(shared.content.trim(), "Site|Zach|Blog|Original footer");
});

test("Shared sidecars are applied with only their own experimental behavior", async (t) => {
  let results = await getSharedEleventy([SIDECAR_FLAG]).toJSON();
  let shared = results.find(({ inputPath }) => inputPath.endsWith("shared.njk"));
  t.assert.strictEqual(shared.content.trim(), "Edited site|Zach|Edited blog|Edited footer");
});

test("A global sidecar isn’t global data of its own", async (t) => {
  let results = await getSharedEleventy([EDITING_FLAG], (eleventyConfig) => {
    eleventyConfig.addTemplate("keys.njk", "{{ metadata.title }}|{{ metadata['$editable'] === undefined }}");
  }).toJSON();
  let keys = results.find(({ inputPath }) => inputPath.endsWith("keys.njk"));
  t.assert.strictEqual(keys.content.trim(), "Edited site|true");
});

test("The data map credits shared values to their sidecars, marked shared", async (t) => {
  let maps = {};
  let elev = getSharedEleventy([EDITING_FLAG], (eleventyConfig) => {
    eleventyConfig.on(DATA_MAP_EVENT, ({ url, content }) => {
      maps[url] = content;
    });
  });
  await elev.write();

  let map = maps["/posts/shared/"];
  t.assert.match(map, /\{via::test\/stubs-editable-sidecar\/_data\/metadata\.\$editable\.json::title::\d+::metadata\.title::shared::/);
  t.assert.match(map, /\{via::test\/stubs-editable-sidecar\/_data\/metadata\.json::author::\d+::metadata\.author::shared::/);
  t.assert.match(map, /\{via::test\/stubs-editable-sidecar\/posts\/posts\.\$editable\.json::section::\d+::section::shared::/);
  t.assert.match(map, /\{via::test\/stubs-editable-sidecar\/_includes\/base\.\$editable\.json::footer::\d+::footer::shared::/);
});

test("Each page lists its layouts and global data, with the sidecars their edits go to", async (t) => {
  let urlToEditable;
  let elev = getSharedEleventy([EDITING_FLAG], (eleventyConfig) => {
    eleventyConfig.on("buildawesome.editable", (map) => {
      urlToEditable = map.urlToEditable;
    });
  });
  await elev.write();

  let page = urlToEditable["/posts/shared/"];
  t.assert.deepStrictEqual(page.layouts, [
    { file: `${DIR}/_includes/base.njk`, sidecar: `${DIR}/_includes/base.$editable.json` },
  ]);
  t.assert.deepStrictEqual(page.globalData, [
    { file: `${DIR}/_data/metadata.json`, sidecar: `${DIR}/_data/metadata.$editable.json`, prefix: ["metadata"] },
    // JavaScript data too, which its sidecar patches
    { file: `${DIR}/_data/site.js`, sidecar: `${DIR}/_data/site.$editable.json`, prefix: ["site"] },
  ]);
  t.assert.ok(page.dataFiles.includes(`${DIR}/posts/posts.json`));
});

test("A sidecar patches what `---js` front matter evaluates to", async (t) => {
  let urlToEditable;
  let maps = {};
  let elev = getEleventy([EDITING_FLAG], (eleventyConfig) => {
    eleventyConfig.addTemplate(
      "posts/scripted.njk",
      '---js\nconst title = "JS title";\nconst draft = true;\nconst $editable = { title: {}, draft: {} };\n---\n{{ title }}|{{ draft }}',
    );
    eleventyConfig.on("buildawesome.editable", (map) => {
      urlToEditable = map.urlToEditable;
    });
    eleventyConfig.on(DATA_MAP_EVENT, ({ url, content }) => {
      maps[url] = content;
    });
  });
  let results = await elev.toJSON();
  let scripted = results.find(({ inputPath }) => inputPath.endsWith("scripted.njk"));
  t.assert.strictEqual(scripted.content.trim(), "Sidecar title|true");

  await elev.write();
  // What each listed property evaluated to, for the edit handler
  t.assert.deepStrictEqual(urlToEditable["/posts/scripted/"].values, { title: "Sidecar title", draft: true });
  // Credited to the sidecar and the template, neither read-only
  t.assert.match(maps["/posts/scripted/"], /\{via::test\/stubs-editable-sidecar\/posts\/scripted\.\$editable\.json::title::\d+::title::::title\}/);
  t.assert.match(maps["/posts/scripted/"], /\{via::test\/stubs-editable-sidecar\/posts\/scripted\.njk::draft::\d+::draft::::draft\}/);
});

function getVirtualEleventy(flags, callback) {
  let editable;
  let maps = {};
  let elev = getEleventy(flags, (eleventyConfig) => {
    eleventyConfig.addTemplate(
      "feeds/posts.njk",
      "{{ title }}|{{ eleventyNavigation.key }}|{{ eleventyNavigation.hidden }}",
      {
        title: "Feed",
        permalink: "/feed.xml",
        eleventyNavigation: { key: "Feed", order: 4 },
        $editable: { "eleventyNavigation.key": {}, "eleventyNavigation.hidden": { type: "boolean" } },
      },
    );
    eleventyConfig.addTemplate(
      "nav.njk",
      "{% for entry in collections.all %}{% if entry.data.eleventyNavigation %}<a>{{ entry.data.eleventyNavigation.key }}</a>{% endif %}{% endfor %}",
    );
    eleventyConfig.on("buildawesome.editable", (map) => {
      editable = map.urlToEditable;
    });
    eleventyConfig.on(DATA_MAP_EVENT, ({ url, content }) => {
      maps[url] = content;
    });
    callback?.(eleventyConfig);
  });
  return { elev, getEditable: () => editable, maps };
}

test("A virtual template’s sidecar overrides the data `addTemplate` gave it", async (t) => {
  let { elev, getEditable, maps } = getVirtualEleventy([EDITING_FLAG]);
  let results = await elev.toJSON();
  let feed = results.find(({ inputPath }) => inputPath.endsWith("feeds/posts.njk"));
  // `posts.$editable.json` sets `title` and `eleventyNavigation.hidden`, and keeps its `key`
  t.assert.strictEqual(feed.content.trim(), "Sidecar feed|Feed|true");

  await elev.write();
  let page = getEditable()["/feed.xml"];
  t.assert.deepStrictEqual(Object.keys(page.ownEditable), ["eleventyNavigation.key", "eleventyNavigation.hidden"]);
  t.assert.partialDeepStrictEqual(page, {
    virtual: true,
    sidecar: `${DIR}/feeds/posts.$editable.json`,
    values: { "eleventyNavigation.key": "Feed", "eleventyNavigation.hidden": true },
  });
  // Shown on another page through a collection: credited to the virtual template, edited through its sidecar
  t.assert.match(maps["/nav/"], /\{via::test\/stubs-editable-sidecar\/feeds\/posts\.njk::eleventyNavigation\.key::\d+::eleventyNavigation\.key::::collections\.all\[\d+\]\.data\.eleventyNavigation\.key\}/);
});

test("A virtual template’s sidecar created after the first build is picked up", async (t) => {
  let sidecar = `${DIR}/feeds/later.$editable.json`;
  fs.rmSync(sidecar, { force: true });
  let elev = getEleventy([EDITING_FLAG], (eleventyConfig) => {
    eleventyConfig.addTemplate("feeds/later.njk", "{{ title }}", { title: "Before" });
  });
  let later = async () => (await elev.toJSON()).find(({ inputPath }) => inputPath.endsWith("later.njk")).content.trim();
  t.assert.strictEqual(await later(), "Before");

  fs.writeFileSync(sidecar, '{\n  "title": "After"\n}\n');
  try {
    // As the watcher reports a file it saw added
    elev.eleventyConfig.eventBus.emit("buildawesome.resourcemodified", `./${sidecar}`);
    elev.config.events.emit("buildawesome#templatemodified", `./${sidecar}`);
    await elev.restart();
    t.assert.strictEqual(await later(), "After");
  } finally {
    fs.rmSync(sidecar, { force: true });
  }
});

function getGeneratedEleventy(name, files, callback) {
  let dir = `test/_generated/editable-sidecar-${name}`;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (let [file, content] of Object.entries(files)) {
    fs.writeFileSync(`${dir}/${file}`, content);
  }
  let elev = new Eleventy(dir, `${dir}/_site`, {
    configPath: false,
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(EDITING_FLAG);
      callback?.(eleventyConfig);
    },
  });
  elev.disableLogger();
  return { dir, elev };
}

test("A sidecar patches the `data` export of a `.11ty.js` template", async (t) => {
  let { dir, elev } = getGeneratedEleventy("11tyjs", {
    "page.11ty.js": `export const data = { title: "Original", seo: { title: "Original", description: "Original" } };
export function render(data) { return [data.title, data.seo.title, data.seo.description].join("|"); }`,
    "page.$editable.json": JSON.stringify({ title: "Edited", seo: { title: "Edited" } }),
  });
  await elev.write();
  t.assert.strictEqual(fs.readFileSync(`${dir}/_site/page/index.html`, "utf8"), "Edited|Edited|Original");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("A sidecar that isn’t valid JSON is named in the error", async (t) => {
  let { dir, elev } = getGeneratedEleventy("malformed", {
    "page.njk": "{{ title }}",
    "page.$editable.json": "{ title: ",
  });
  await t.assert.rejects(elev.toJSON(), (error) => {
    let messages = [];
    for (let e = error; e; e = e.cause) {
      messages.push(e.message);
    }
    return messages.some((message) => message.includes(`${dir}/page.$editable.json`));
  });
  fs.rmSync(dir, { recursive: true, force: true });
});
