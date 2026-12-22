import test, { describe } from "node:test";
import fs from "node:fs";
import path from "node:path";
import Eleventy from "../src/Core.js";
import { DATA_MAP_EVENT } from "../src/Data/DataSourceLocation.js";
import { EDITING_FLAG } from "../src/Data/Editable.js";

const ROOT = "test/_generated/incremental-data-files";

function createProject(name) {
  let dir = `${ROOT}/${name}`;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "posts"), { recursive: true });
  fs.writeFileSync(path.join(dir, "eleventy.config.js"), "export default function($config) {};");
  fs.writeFileSync(path.join(dir, "posts/posts.11tydata.json"), JSON.stringify({ tags: ["posts"] }));
  fs.writeFileSync(
    path.join(dir, "posts/a.njk"),
    "---\ntitle: A\neleventyImport:\n  collections: [quotes]\n---\n{{ title }}{% for q in collections.quotes %} {{ q.templateContent | safe }}{% endfor %}",
  );
  fs.writeFileSync(path.join(dir, "posts/b.njk"), "---\ntitle: B\n$editable:\n  title: {}\n---\n{{ title }}");
  fs.writeFileSync(path.join(dir, "quote.njk"), "---\ntags: quotes\nwho: Ada\n---\nSaid {{ who }}");
  for (let n of [1, 2, 3]) {
    fs.writeFileSync(
      path.join(dir, `list-${n}.njk`),
      "---\neleventyImport:\n  collections: [posts]\n---\n{% for p in collections.posts %}{{ p.data.title }},{% endfor %}",
    );
  }
  return dir;
}

async function getWatchInstance(dir, { config } = {}) {
  let elev = new Eleventy(dir, `${dir}/_site`, {
    configPath: `${dir}/eleventy.config.js`,
    config($config) {
      $config.addExperimentalBehavior(EDITING_FLAG);
      $config.setConcurrency(1);
      config?.($config);
    },
  });
  elev.disableLogger();
  elev.setIncrementalBuild(true);
  elev.setRunMode("watch");
  await elev.init();
  await elev.write();

  elev.watcher = { watchTargets() {}, close() {} };
  elev.startWatch = async () => {};

  let reloads = [];
  elev.eleventyServe.reload = async (event) => {
    reloads.push({
      urls: (event.build?.templates || []).map((entry) => entry.url).sort(),
    });
  };

  return {
    elev,
    reloads,
    async trigger(file, content) {
      if (content === undefined) {
        fs.rmSync(path.join(dir, file));
        elev.eleventyConfig.existsCache.delete(`./${dir}/${file}`);
      } else {
        fs.writeFileSync(path.join(dir, file), content);
      }
      reloads.length = 0;
      await elev.triggerWatchRunForPath(`./${dir}/${file}`);
      return reloads;
    },
    read(file) {
      return fs.readFileSync(path.join(dir, "_site", file), "utf8");
    },
  };
}

test.after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
});

describe("Incremental builds of data files and sidecars", { concurrency: true }, () => {
  test("A changed template and the templates that consume it reload once", async (t) => {
    let dir = createProject("template");
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("posts/a.njk", fs.readFileSync(path.join(dir, "posts/a.njk"), "utf8").replace("title: A", "title: Z"));

    t.assert.strictEqual(reloads.length, 1);
    t.assert.deepStrictEqual(reloads[0].urls, ["/list-1/", "/list-2/", "/list-3/", "/posts/a/"]);
    t.assert.strictEqual(read("list-1/index.html"), "Z,B,");
  });

  test("A changed template reads the current `templateContent` of what it imports", async (t) => {
    let dir = createProject("dependency");
    let { trigger, read } = await getWatchInstance(dir);
    fs.writeFileSync(path.join(dir, "quote.njk"), "---\ntags: quotes\nwho: Grace\n---\nSaid {{ who }}");
    await trigger("quote.njk", fs.readFileSync(path.join(dir, "quote.njk"), "utf8"));

    let reloads = await trigger("posts/a.njk", fs.readFileSync(path.join(dir, "posts/a.njk"), "utf8").replace("title: A", "title: Y"));
    t.assert.ok(reloads[0].urls.includes("/posts/a/"));
    t.assert.strictEqual(read("posts/a/index.html"), "Y Said Grace");
  });

  test("A data file change reloads once", async (t) => {
    let dir = createProject("data-file");
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("posts/posts.11tydata.json", JSON.stringify({ tags: ["posts"], title: "D" }));

    t.assert.strictEqual(reloads.length, 1);
    t.assert.strictEqual(read("posts/b/index.html"), "B");
  });

  test("A page’s own sidecar edit emits only that page’s data map", async (t) => {
    let dir = createProject("sidecar-data-maps");
    let urls = [];
    let { trigger, read } = await getWatchInstance(dir, {
      config($config) {
        $config.on(DATA_MAP_EVENT, ({ url }) => urls.push(url));
      },
    });

    urls.length = 0;
    await trigger("posts/b.$editable.json", JSON.stringify({ title: "S" }));
    t.assert.deepStrictEqual(urls, ["/posts/b/"]);
    t.assert.strictEqual(read("list-1/index.html"), "A,S,");

    // A template change still emits every written page’s map
    urls.length = 0;
    await trigger("posts/a.njk", fs.readFileSync(path.join(dir, "posts/a.njk"), "utf8").replace("title: A", "title: Z"));
    t.assert.deepStrictEqual(urls.sort(), ["/list-1/", "/list-2/", "/list-3/", "/posts/a/"]);
  });

  const LISTS = ["/list-1/", "/list-2/", "/list-3/"];

  test("A page’s own sidecar rebuilds the page and the templates that consume it", async (t) => {
    let dir = createProject("sidecar");
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("posts/b.$editable.json", JSON.stringify({ title: "S" }));

    t.assert.deepStrictEqual(reloads.map(({ urls }) => urls), [[...LISTS, "/posts/b/"]]);
    t.assert.strictEqual(read("posts/b/index.html"), "S");
    t.assert.strictEqual(read("list-1/index.html"), "A,S,");
  });

  test("Deleting a page’s own sidecar rebuilds the page and the templates that consume it", async (t) => {
    let dir = createProject("sidecar-delete");
    fs.writeFileSync(path.join(dir, "posts/b.$editable.json"), JSON.stringify({ title: "S" }));
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("posts/b.$editable.json");

    t.assert.deepStrictEqual(reloads.map(({ urls }) => urls), [[...LISTS, "/posts/b/"]]);
    t.assert.strictEqual(read("list-1/index.html"), "A,B,");
  });

  test("A page’s own template data file rebuilds the page and the templates that consume it", async (t) => {
    let dir = createProject("template-data");
    fs.writeFileSync(path.join(dir, "posts/b.njk"), "{{ title }}");
    fs.writeFileSync(path.join(dir, "posts/b.11tydata.json"), JSON.stringify({ title: "B" }));
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("posts/b.11tydata.json", JSON.stringify({ title: "T" }));

    t.assert.deepStrictEqual(reloads.map(({ urls }) => urls), [[...LISTS, "/posts/b/"]]);
    t.assert.strictEqual(read("posts/b/index.html"), "T");
    t.assert.strictEqual(read("list-1/index.html"), "A,T,");
  });

  test("A directory data file named like a template in it reloads once", async (t) => {
    let dir = createProject("template-data-directory");
    fs.writeFileSync(path.join(dir, "posts/posts.njk"), "---\ntitle: P\n---\n{{ title }}");
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("posts/posts.11tydata.json", JSON.stringify({ tags: ["posts"], title: "D" }));

    t.assert.strictEqual(reloads.length, 1);
    t.assert.strictEqual(read("posts/b/index.html"), "B");
  });

  test("A directory data file’s sidecar reloads once", async (t) => {
    let dir = createProject("sidecar-directory");
    let { trigger } = await getWatchInstance(dir);
    let reloads = await trigger("posts/posts.11tydata.$editable.json", JSON.stringify({ extra: 1 }));

    t.assert.strictEqual(reloads.length, 1);
  });

  test("A sidecar two templates could own reloads once", async (t) => {
    let dir = createProject("sidecar-ambiguous");
    fs.writeFileSync(path.join(dir, "posts/c.njk"), "---\ntitle: C\n---\n{{ title }}");
    fs.writeFileSync(path.join(dir, "posts/c.md"), "---\ntitle: C\npermalink: /c-md/\n---\n{{ title }}");
    let { trigger } = await getWatchInstance(dir);
    let reloads = await trigger("posts/c.$editable.json", JSON.stringify({ title: "S" }));

    t.assert.strictEqual(reloads.length, 1);
  });

  test("A sidecar queued with a layout change reloads once", async (t) => {
    let dir = createProject("sidecar-layout");
    fs.mkdirSync(path.join(dir, "_includes"));
    fs.writeFileSync(path.join(dir, "_includes/base.njk"), "<main>{{ content | safe }}</main>");
    fs.writeFileSync(path.join(dir, "posts/b.njk"), "---\ntitle: B\nlayout: base.njk\n$editable:\n  title: {}\n---\n{{ title }}");
    let { elev, trigger, read } = await getWatchInstance(dir);

    fs.writeFileSync(path.join(dir, "_includes/base.njk"), "<article>{{ content | safe }}</article>");
    elev.watchQueue.addToPendingQueue(`./${dir}/_includes/base.njk`);
    let reloads = await trigger("posts/b.$editable.json", JSON.stringify({ title: "S" }));

    t.assert.strictEqual(reloads.length, 1);
    t.assert.strictEqual(read("posts/b/index.html"), "<article>S</article>");
  });

  test("A paginated template’s sidecar writes each of its pages", async (t) => {
    let dir = createProject("sidecar-paginated");
    fs.writeFileSync(
      path.join(dir, "paged.njk"),
      "---\ntitle: P\ntags: posts\npagination:\n  data: items\n  size: 1\nitems: [1, 2, 3]\npermalink: /paged/{{ pagination.pageNumber }}/\n$editable:\n  title: {}\n---\n{{ title }} {{ pagination.items[0] }}",
    );
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("paged.$editable.json", JSON.stringify({ title: "Q" }));

    t.assert.deepStrictEqual(reloads.map(({ urls }) => urls), [[...LISTS, "/paged/0/", "/paged/1/", "/paged/2/"]]);
    t.assert.strictEqual(read("paged/2/index.html"), "Q 3");
  });

  // A page and the lists showing global data
  function addSiteData(dir) {
    fs.mkdirSync(path.join(dir, "_data"));
    fs.writeFileSync(path.join(dir, "_data/site.json"), JSON.stringify({ name: "Old" }));
    fs.writeFileSync(path.join(dir, "posts/b.njk"), "---\ntitle: B\n---\n{{ title }} {{ site.name }}");
    fs.writeFileSync(
      path.join(dir, "list-1.njk"),
      "---\neleventyImport:\n  collections: [posts]\n---\n{{ site.name }}:{% for p in collections.posts %}{{ p.data.title }},{% endfor %}",
    );
    return dir;
  }

  test("A global data file’s sidecar rebuilds every template that reads it", async (t) => {
    let dir = addSiteData(createProject("sidecar-global"));
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("_data/site.$editable.json", JSON.stringify({ name: "New" }));

    t.assert.strictEqual(reloads.length, 1);
    t.assert.strictEqual(read("list-1/index.html"), "New:A,B,");
  });
});
