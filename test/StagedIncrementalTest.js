import test, { describe } from "node:test";
import fs from "node:fs";
import path from "node:path";
import Eleventy from "../src/Core.js";
import { DATA_MAP_EVENT } from "../src/Data/DataSourceLocation.js";
import { EDITING_FLAG } from "../src/Data/Editable.js";

const ROOT = "test/_generated/staged-incremental";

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

async function getWatchInstance(dir, { staged = true, incremental = true, config } = {}) {
  let elev = new Eleventy(dir, `${dir}/_site`, {
    configPath: `${dir}/eleventy.config.js`,
    config($config) {
      $config.configureFeatures({ stagedIncremental: staged });
      $config.addExperimentalBehavior(EDITING_FLAG);
      $config.setConcurrency(1);
      config?.($config);
    },
  });
  elev.disableLogger();
  elev.setIncrementalBuild(incremental);
  elev.setRunMode("watch");
  await elev.init();
  await elev.write();

  elev.watcher = { watchTargets() {}, close() {} };
  elev.startWatch = async () => {};

  let reloads = [];
  elev.eleventyServe.reload = async (event) => {
    reloads.push({
      buildId: event.buildId,
      stage: event.build?.stage,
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

describe("Staged incremental builds", { concurrency: true }, () => {
  test("The changed template is written and reloaded before the templates that consume it", async (t) => {
    let dir = createProject("stages");
    let primaryOutput;
    let { trigger, read } = await getWatchInstance(dir, {
      config($config) {
        $config.on("buildawesome.afterprimary", () => {
          primaryOutput = { post: read("posts/a/index.html"), list: read("list-1/index.html") };
        });
      },
    });

    let reloads = await trigger("posts/a.njk", fs.readFileSync(path.join(dir, "posts/a.njk"), "utf8").replace("title: A", "title: Z"));

    t.assert.strictEqual(reloads.length, 2);
    t.assert.deepStrictEqual(reloads[0], { buildId: reloads[1].buildId, stage: "primary", urls: ["/posts/a/"] });
    t.assert.deepStrictEqual(reloads[1].stage, "secondary");
    t.assert.deepStrictEqual(reloads[1].urls, ["/list-1/", "/list-2/", "/list-3/"]);

    // The first stage’s writes only: the lists still showed the old title
    t.assert.strictEqual(primaryOutput.post, "Z Said Ada");
    t.assert.strictEqual(primaryOutput.list, "A,B,");
    t.assert.strictEqual(read("list-1/index.html"), "Z,B,");
  });

  test("A changed template reads the current `templateContent` of what it imports", async (t) => {
    let dir = createProject("dependency");
    let { trigger, read } = await getWatchInstance(dir);
    fs.writeFileSync(path.join(dir, "quote.njk"), "---\ntags: quotes\nwho: Grace\n---\nSaid {{ who }}");
    await trigger("quote.njk", fs.readFileSync(path.join(dir, "quote.njk"), "utf8"));

    let reloads = await trigger("posts/a.njk", fs.readFileSync(path.join(dir, "posts/a.njk"), "utf8").replace("title: A", "title: Y"));
    t.assert.deepStrictEqual(reloads[0].urls, ["/posts/a/"]);
    t.assert.strictEqual(read("posts/a/index.html"), "Y Said Grace");
  });

  test("A data file change is built in a single pass", async (t) => {
    let dir = createProject("data-file");
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("posts/posts.11tydata.json", JSON.stringify({ tags: ["posts"], title: "D" }));

    t.assert.strictEqual(reloads.length, 1);
    t.assert.strictEqual(reloads[0].stage, undefined);
    t.assert.strictEqual(read("posts/b/index.html"), "B");
  });

  test("A change during the second stage supersedes it, and its templates are written in the next build", async (t) => {
    let dir = createProject("superseded");
    let builds = 0;
    let after = 0;
    let elev;
    let instance = await getWatchInstance(dir, {
      config($config) {
        $config.on("buildawesome.afterprimary", () => {
          builds++;
          if (builds === 1) {
            // Arrives while the first build’s second stage waits to start
            fs.writeFileSync(path.join(dir, "posts/b.njk"), "---\ntitle: X\n---\n{{ title }}");
            elev.watchQueue.addToPendingQueue(`./${dir}/posts/b.njk`);
          }
        });
        $config.on("buildawesome.after", () => {
          after++;
        });
      },
    });
    elev = instance.elev;
    let { trigger, read } = instance;
    after = 0;

    let reloads = await trigger("posts/a.njk", fs.readFileSync(path.join(dir, "posts/a.njk"), "utf8").replace("title: A", "title: Z"));

    // Build one: its second stage wrote nothing. Build two: the new change first, then both builds’ lists
    t.assert.deepStrictEqual(
      reloads.map(({ stage, urls }) => [stage, urls]),
      [
        ["primary", ["/posts/a/"]],
        ["secondary", []],
        ["primary", ["/posts/b/"]],
        ["secondary", ["/list-1/", "/list-2/", "/list-3/"]],
      ],
    );
    t.assert.strictEqual(after, 2);
    t.assert.strictEqual(read("list-1/index.html"), "Z,X,");
  });

  test("`buildawesome.after` fires once per staged build, with every result", async (t) => {
    let dir = createProject("after");
    let results = [];
    let { trigger } = await getWatchInstance(dir, {
      config($config) {
        $config.on("buildawesome.after", (event) => {
          results.push(event.results.map((entry) => entry.url).sort());
        });
      },
    });
    results.length = 0;

    await trigger("posts/a.njk", fs.readFileSync(path.join(dir, "posts/a.njk"), "utf8").replace("title: A", "title: Z"));
    t.assert.deepStrictEqual(results, [["/list-1/", "/list-2/", "/list-3/", "/posts/a/"]]);
  });

  test("Each stage emits data maps only for the pages it writes", async (t) => {
    let dir = createProject("data-maps");
    let stages = [[]];
    let { trigger } = await getWatchInstance(dir, {
      config($config) {
        $config.on(DATA_MAP_EVENT, ({ url, content }) => stages.at(-1).push([url, content]));
        $config.on("buildawesome.afterprimary", () => stages.push([]));
      },
    });

    stages = [[]];
    await trigger("posts/a.njk", fs.readFileSync(path.join(dir, "posts/a.njk"), "utf8").replace("title: A", "title: Z"));

    t.assert.deepStrictEqual(stages.map((maps) => maps.map(([url]) => url).sort()), [
      ["/posts/a/"],
      ["/list-1/", "/list-2/", "/list-3/"],
    ]);
    t.assert.ok(stages.flat().every(([, content]) => content.startsWith("{via-version::")));
  });

  for (let staged of [true, false]) {
    test(`A page’s own sidecar edit emits only that page’s data map${staged ? "" : " (not staged)"}`, async (t) => {
      let dir = createProject(`sidecar-data-maps-${staged}`);
      let urls = [];
      let { trigger, read } = await getWatchInstance(dir, {
        staged,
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
  }

  test("Without the feature, an incremental build writes and reloads once", async (t) => {
    let dir = createProject("off");
    let { trigger, read } = await getWatchInstance(dir, { staged: false });
    let reloads = await trigger("posts/a.njk", fs.readFileSync(path.join(dir, "posts/a.njk"), "utf8").replace("title: A", "title: Z"));

    t.assert.strictEqual(reloads.length, 1);
    t.assert.strictEqual(reloads[0].stage, undefined);
    t.assert.deepStrictEqual(reloads[0].urls, ["/list-1/", "/list-2/", "/list-3/", "/posts/a/"]);
    t.assert.strictEqual(read("list-1/index.html"), "Z,B,");
  });

  const LISTS = ["/list-1/", "/list-2/", "/list-3/"];
  let stages = (reloads) => reloads.map(({ stage, urls }) => [stage, urls]);

  test("A page’s own sidecar is staged as an edit to the page", async (t) => {
    let dir = createProject("sidecar");
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("posts/b.$editable.json", JSON.stringify({ title: "S" }));

    t.assert.deepStrictEqual(stages(reloads), [
      ["primary", ["/posts/b/"]],
      ["secondary", LISTS],
    ]);
    t.assert.strictEqual(read("posts/b/index.html"), "S");
    t.assert.strictEqual(read("list-1/index.html"), "A,S,");
  });

  test("Deleting a page’s own sidecar is staged as an edit to the page", async (t) => {
    let dir = createProject("sidecar-delete");
    fs.writeFileSync(path.join(dir, "posts/b.$editable.json"), JSON.stringify({ title: "S" }));
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("posts/b.$editable.json");

    t.assert.deepStrictEqual(stages(reloads), [
      ["primary", ["/posts/b/"]],
      ["secondary", LISTS],
    ]);
    t.assert.strictEqual(read("list-1/index.html"), "A,B,");
  });

  test("A page’s own template data file is staged as an edit to the page", async (t) => {
    let dir = createProject("template-data");
    fs.writeFileSync(path.join(dir, "posts/b.njk"), "{{ title }}");
    fs.writeFileSync(path.join(dir, "posts/b.11tydata.json"), JSON.stringify({ title: "B" }));
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("posts/b.11tydata.json", JSON.stringify({ title: "T" }));

    t.assert.deepStrictEqual(stages(reloads), [
      ["primary", ["/posts/b/"]],
      ["secondary", LISTS],
    ]);
    t.assert.strictEqual(read("posts/b/index.html"), "T");
    t.assert.strictEqual(read("list-1/index.html"), "A,T,");
  });

  test("A directory data file named like a template in it is built in a single pass", async (t) => {
    let dir = createProject("template-data-directory");
    fs.writeFileSync(path.join(dir, "posts/posts.njk"), "---\ntitle: P\n---\n{{ title }}");
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("posts/posts.11tydata.json", JSON.stringify({ tags: ["posts"], title: "D" }));

    t.assert.strictEqual(reloads.length, 1);
    t.assert.strictEqual(reloads[0].stage, undefined);
    t.assert.strictEqual(read("posts/b/index.html"), "B");
  });

  test("A directory data file’s sidecar is built in a single pass", async (t) => {
    let dir = createProject("sidecar-directory");
    let { trigger } = await getWatchInstance(dir);
    let reloads = await trigger("posts/posts.11tydata.$editable.json", JSON.stringify({ extra: 1 }));

    t.assert.strictEqual(reloads.length, 1);
    t.assert.strictEqual(reloads[0].stage, undefined);
  });

  test("A sidecar two templates could own is built in a single pass", async (t) => {
    let dir = createProject("sidecar-ambiguous");
    fs.writeFileSync(path.join(dir, "posts/c.njk"), "---\ntitle: C\n---\n{{ title }}");
    fs.writeFileSync(path.join(dir, "posts/c.md"), "---\ntitle: C\npermalink: /c-md/\n---\n{{ title }}");
    let { trigger } = await getWatchInstance(dir);
    let reloads = await trigger("posts/c.$editable.json", JSON.stringify({ title: "S" }));

    t.assert.strictEqual(reloads.length, 1);
    t.assert.strictEqual(reloads[0].stage, undefined);
  });

  test("A sidecar queued with a layout change is built in a single pass", async (t) => {
    let dir = createProject("sidecar-layout");
    fs.mkdirSync(path.join(dir, "_includes"));
    fs.writeFileSync(path.join(dir, "_includes/base.njk"), "<main>{{ content | safe }}</main>");
    fs.writeFileSync(path.join(dir, "posts/b.njk"), "---\ntitle: B\nlayout: base.njk\n$editable:\n  title: {}\n---\n{{ title }}");
    let { elev, trigger, read } = await getWatchInstance(dir);

    fs.writeFileSync(path.join(dir, "_includes/base.njk"), "<article>{{ content | safe }}</article>");
    elev.watchQueue.addToPendingQueue(`./${dir}/_includes/base.njk`);
    let reloads = await trigger("posts/b.$editable.json", JSON.stringify({ title: "S" }));

    t.assert.strictEqual(reloads.length, 1);
    t.assert.strictEqual(reloads[0].stage, undefined);
    t.assert.strictEqual(read("posts/b/index.html"), "<article>S</article>");
  });

  test("A paginated template’s sidecar writes each of its pages first", async (t) => {
    let dir = createProject("sidecar-paginated");
    fs.writeFileSync(
      path.join(dir, "paged.njk"),
      "---\ntitle: P\ntags: posts\npagination:\n  data: items\n  size: 1\nitems: [1, 2, 3]\npermalink: /paged/{{ pagination.pageNumber }}/\n$editable:\n  title: {}\n---\n{{ title }} {{ pagination.items[0] }}",
    );
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("paged.$editable.json", JSON.stringify({ title: "Q" }));

    t.assert.deepStrictEqual(stages(reloads), [
      ["primary", ["/paged/0/", "/paged/1/", "/paged/2/"]],
      ["secondary", LISTS],
    ]);
    t.assert.strictEqual(read("paged/2/index.html"), "Q 3");
  });

  test("The secondary stage waits for `buildawesome.reload` listeners", async (t) => {
    let dir = createProject("page-fetches");
    let order = [];
    let { elev, trigger } = await getWatchInstance(dir, {
      config($config) {
        $config.on("buildawesome.after", () => order.push("after"));
        // As a plugin waits for open pages: awaited before the secondary stage
        $config.on("buildawesome.reload", async ({ build }) => {
          if (build?.stage !== "primary") {
            return;
          }
          let urls = build.templates.filter((entry) => entry.changed !== false).map(({ url }) => url);
          order.push(`wait ${urls.join(",")}`);
        });
      },
    });
    let reload = elev.eleventyServe.reload;
    elev.eleventyServe.reload = async (event) => {
      order.push(`reload ${event.build.stage}`);
      return reload(event);
    };
    order.length = 0;

    await trigger("posts/a.njk", fs.readFileSync(path.join(dir, "posts/a.njk"), "utf8").replace("title: A", "title: Z"));
    t.assert.deepStrictEqual(order, ["reload primary", "wait /posts/a/", "after", "reload secondary"]);
  });

  // A page and the lists showing global data, edited from the page through the global data file’s sidecar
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

  test("A global data edit with no page it was made from is built in a single pass", async (t) => {
    let dir = addSiteData(createProject("edited-from-nowhere"));
    let { trigger, read } = await getWatchInstance(dir);
    let reloads = await trigger("_data/site.$editable.json", JSON.stringify({ name: "New" }));

    t.assert.strictEqual(reloads.length, 1);
    t.assert.strictEqual(reloads[0].stage, undefined);
    t.assert.strictEqual(read("list-1/index.html"), "New:A,B,");
  });
});
