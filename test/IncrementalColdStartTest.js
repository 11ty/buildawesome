import test, { describe } from "node:test";
import fs from "node:fs";
import path from "node:path";
import Eleventy from "../src/Core.js";
import PathNormalizer from "../src/Util/PathNormalizer.js";
import { IncrementalState } from "../src/Util/IncrementalState.js";

const ROOT = "test/_generated/incremental-cold-start";

// Not in the project’s `.cache`, which changes `.gitignore` results in other tests
IncrementalState.directory = `${ROOT}/.state`;

function createProject(name, files = {}) {
  let dir = `${ROOT}/${name}`;
  fs.rmSync(dir, { recursive: true, force: true });
  let all = {
    "buildawesome.config.js": "export default function($config) {};",
    "_includes/header.njk": "Header",
    "_includes/layout.njk": "<main>{{ content | safe }}</main>",
    "_data/site.json": JSON.stringify({ title: "Site" }),
    "_data/other.json": JSON.stringify({ value: "Other" }),
    "header.njk": "{% rendered %}{% include 'header.njk' %}",
    "title.njk": "{% rendered %}{{ site.title }}",
    "layout.md": "---\nlayout: layout.njk\n---\n{% rendered %}Page",
    "static.njk": "{% rendered %}Static",
    ...files,
  };
  for (let [file, content] of Object.entries(all)) {
    write(dir, file, content);
  }
  return dir;
}

function write(dir, file, content) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
}

function getStatePath(elev) {
  return IncrementalState.getFilePath(elev.directories.input, elev.directories.output);
}

// Each build is a new instance, as a new process would be
async function build(dir, { incremental = true, runMode, config } = {}) {
  let rendered = new Set();
  let elev = new Eleventy(dir, `${dir}/_site`, {
    configPath: `${dir}/buildawesome.config.js`,
    config($config) {
      $config.addShortcode("rendered", function () {
        rendered.add(this.page.inputPath);
        return "";
      });
      config?.($config);
    },
  });
  elev.disableLogger();
  elev.setIncrementalBuild(incremental);
  if (runMode) {
    elev.setRunMode(runMode);
  }
  await elev.write();
  elev.watcher = { watchTargets() {}, close() {} };
  elev.startWatch = async () => {};

  let toList = () =>
    Array.from(rendered)
      .map((entry) => PathNormalizer.normalizeSeperator(path.relative(dir, entry)))
      .sort();

  return {
    elev,
    statePath: getStatePath(elev),
    rendered: toList(),
    writeCount: elev.writer.getMetadata().writeCount,
    // Watch mode: write a file, rebuild and return what rendered
    async trigger(file, content) {
      write(dir, file, content);
      rendered.clear();
      await elev.triggerWatchRunForPath(`./${dir}/${file}`);
      return toList();
    },
  };
}

function read(dir, file) {
  return fs.readFileSync(path.join(dir, "_site", file), "utf8");
}

const ALL = ["header.njk", "layout.md", "static.njk", "title.njk"];

describe("Cold start incremental", { concurrency: true }, () => {
  test.after(() => {
    fs.rmSync(ROOT, { recursive: true, force: true });
  });

  test("Nothing changed renders nothing", async (t) => {
    let dir = createProject("unchanged");
    let first = await build(dir);
    t.after(() => fs.rmSync(first.statePath, { force: true }));
    t.assert.deepStrictEqual(first.rendered, ALL);
    t.assert.strictEqual(fs.existsSync(first.statePath), true);

    let second = await build(dir);
    t.assert.deepStrictEqual(second.rendered, []);
    t.assert.strictEqual(read(dir, "layout/index.html"), "<main><p>Page</p>\n</main>");
  });

  test("Changed template only renders itself", async (t) => {
    let dir = createProject("template");
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    write(dir, "static.njk", "{% rendered %}Static 2");
    t.assert.deepStrictEqual((await build(dir)).rendered, ["static.njk"]);
    t.assert.strictEqual(read(dir, "static/index.html"), "Static 2");
  });

  test("Changed include and layout only render templates that use them", async (t) => {
    let dir = createProject("include-layout");
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    write(dir, "_includes/header.njk", "Header 2");
    t.assert.deepStrictEqual((await build(dir)).rendered, ["header.njk"]);
    t.assert.strictEqual(read(dir, "header/index.html"), "Header 2");

    write(dir, "_includes/layout.njk", "<main class=\"v2\">{{ content | safe }}</main>");
    t.assert.deepStrictEqual((await build(dir)).rendered, ["layout.md"]);
    t.assert.strictEqual(read(dir, "layout/index.html"), "<main class=\"v2\"><p>Page</p>\n</main>");
  });

  test("Changed global data only renders templates that read it", async (t) => {
    let dir = createProject("global-data");
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    write(dir, "_data/site.json", JSON.stringify({ title: "Site 2" }));
    t.assert.deepStrictEqual((await build(dir)).rendered, ["title.njk"]);
    t.assert.strictEqual(read(dir, "title/index.html"), "Site 2");

    write(dir, "_data/other.json", JSON.stringify({ value: "Other 2" }));
    t.assert.deepStrictEqual((await build(dir)).rendered, []);
  });

  test("Changed configuration runs a full build", async (t) => {
    let dir = createProject("config");
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    write(dir, "buildawesome.config.js", "export default function($config) { $config.addGlobalData('x', 1); };");
    t.assert.deepStrictEqual((await build(dir)).rendered, ALL);
  });

  test("Deleted output renders its template again", async (t) => {
    let dir = createProject("deleted-output");
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    fs.rmSync(path.join(dir, "_site/static/index.html"));
    t.assert.deepStrictEqual((await build(dir)).rendered, ["static.njk"]);
    t.assert.strictEqual(read(dir, "static/index.html"), "Static");
  });

  test("Output changed outside of the build renders its template again", async (t) => {
    let dir = createProject("changed-output");
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    fs.writeFileSync(path.join(dir, "_site/static/index.html"), "Edited by hand");
    t.assert.deepStrictEqual((await build(dir)).rendered, ["static.njk"]);
    t.assert.strictEqual(read(dir, "static/index.html"), "Static");
  });

  test("Output changed with the same size and mtime renders its template again", async (t) => {
    let dir = createProject("kept-mtime");
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    let outputPath = path.join(dir, "_site/static/index.html");
    let { atime, mtime } = fs.statSync(outputPath);
    fs.writeFileSync(outputPath, "Edits!");
    fs.utimesSync(outputPath, atime, mtime);
    t.assert.deepStrictEqual((await build(dir)).rendered, ["static.njk"]);
    t.assert.strictEqual(read(dir, "static/index.html"), "Static");
  });

  test("Touched output renders its template again", async (t) => {
    let dir = createProject("touched-build");
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    let outputPath = path.join(dir, "_site/static/index.html");
    let future = new Date(Date.now() + 60_000);
    fs.utimesSync(outputPath, future, future);
    t.assert.deepStrictEqual((await build(dir)).rendered, ["static.njk"]);
  });

  test("The state directory is ignored", async (t) => {
    let dir = createProject("ignored-state");
    let { elev, statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));
    t.assert.ok(elev.config.ignores.has(`${IncrementalState.directory}/**`));
  });

  test("Missing or corrupt state runs a full build", async (t) => {
    let dir = createProject("missing-state");
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    fs.rmSync(statePath);
    t.assert.deepStrictEqual((await build(dir)).rendered, ALL);

    fs.writeFileSync(statePath, "{");
    t.assert.deepStrictEqual((await build(dir)).rendered, ALL);
  });

  test("A failed build deletes the state", async (t) => {
    let dir = createProject("failed");
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    write(dir, "static.njk", "{% rendered %}{% if %}");
    await t.assert.rejects(build(dir));
    t.assert.strictEqual(fs.existsSync(statePath), false);

    write(dir, "static.njk", "{% rendered %}Static 2");
    t.assert.deepStrictEqual((await build(dir)).rendered, ALL);
  });

  test("Without --incremental nothing is saved", async (t) => {
    let dir = createProject("not-incremental");
    let { statePath } = await build(dir, { incremental: false });
    t.assert.strictEqual(fs.existsSync(statePath), false);
  });

  test("With the `incrementalDiskCache` feature off nothing is saved", async (t) => {
    let dir = createProject("no-cache");
    let { statePath } = await build(dir, {
      config($config) {
        $config.configureFeatures({ incrementalDiskCache: false });
      },
    });
    t.assert.strictEqual(fs.existsSync(statePath), false);
  });

  test("Collection consumers render with unchanged members’ content", async (t) => {
    let dir = createProject("collections", {
      "posts/a.md": "---\ntags: post\n---\n{% rendered %}A",
      "posts/b.md": "---\ntags: post\n---\n{% rendered %}B",
      "list.njk":
        "---\neleventyImport:\n  collections: [post]\n---\n{% rendered %}{% for p in collections.post %}{{ p.content | safe }}{% endfor %}",
    });
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    write(dir, "posts/a.md", "---\ntags: post\n---\n{% rendered %}A 2");
    let { rendered } = await build(dir);
    t.assert.deepStrictEqual(
      rendered.filter((entry) => !entry.startsWith("posts/b")),
      ["list.njk", "posts/a.md"],
    );
    t.assert.strictEqual(read(dir, "list/index.html"), "<p>A 2</p>\n<p>B</p>\n");
  });

  test("Pagination renders every page of a changed template", async (t) => {
    let dir = createProject("pagination", {
      "paged.njk":
        "---\npagination:\n  data: items\n  size: 1\nitems: [1, 2]\npermalink: \"paged/{{ pagination.pageNumber }}/\"\n---\n{% rendered %}Item {{ pagination.items[0] }}",
    });
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    write(
      dir,
      "paged.njk",
      "---\npagination:\n  data: items\n  size: 1\nitems: [1, 2, 3]\npermalink: \"paged/{{ pagination.pageNumber }}/\"\n---\n{% rendered %}Item! {{ pagination.items[0] }}",
    );
    t.assert.deepStrictEqual((await build(dir)).rendered, ["paged.njk"]);
    t.assert.strictEqual(read(dir, "paged/2/index.html"), "Item! 3");

    fs.rmSync(path.join(dir, "_site/paged/1/index.html"));
    t.assert.deepStrictEqual((await build(dir)).rendered, ["paged.njk"]);
    t.assert.strictEqual(read(dir, "paged/1/index.html"), "Item! 2");
  });

  test("JavaScript template renders when a module it imports changes", async (t) => {
    let dir = createProject("javascript", {
      "lib/value.js": "export default 'One';",
      "script.11ty.js": "import value from './lib/value.js';\nexport default function() { return value; };",
    });
    let { statePath } = await build(dir);
    t.after(() => fs.rmSync(statePath, { force: true }));

    write(dir, "lib/value.js", "export default 'Two!';");
    let { rendered } = await build(dir);
    t.assert.deepStrictEqual(rendered, []);
    t.assert.strictEqual(read(dir, "script/index.html"), "Two!");
  });

  test("Watch mode saves state when it closes, not after each build", async (t) => {
    let dir = createProject("watch");
    let first = await build(dir, { runMode: "watch" });
    t.after(() => fs.rmSync(first.statePath, { force: true }));
    t.assert.strictEqual(fs.existsSync(first.statePath), false);
    await first.elev.close();
    t.assert.strictEqual(fs.existsSync(first.statePath), true);

    write(dir, "static.njk", "{% rendered %}Static 2");
    let second = await build(dir, { runMode: "watch" });
    t.assert.deepStrictEqual(second.rendered, ["static.njk"]);
    t.assert.strictEqual(second.elev.watchQueue.isBuildRunning(), false);

    t.assert.deepStrictEqual(await second.trigger("_includes/header.njk", "Header 3"), ["header.njk"]);
    t.assert.strictEqual(read(dir, "header/index.html"), "Header 3");
    await second.elev.close();

    // The state saved on close includes the rebuild
    let third = await build(dir, { runMode: "watch" });
    t.assert.deepStrictEqual(third.rendered, []);
    await third.elev.close();
  });

  test("A process doesn’t overwrite state another process saved since it started", async (t) => {
    let dir = createProject("two-processes");
    let first = await build(dir, { runMode: "watch" });
    let second = await build(dir, { runMode: "watch" });
    t.after(() => fs.rmSync(first.statePath, { force: true }));

    await first.elev.close();
    let saved = fs.readFileSync(first.statePath, "utf8");
    // A rebuild, so the second process has different state to save
    t.assert.deepStrictEqual(await second.trigger("static.njk", "{% rendered %}Static 2"), ["static.njk"]);

    await second.elev.close();
    t.assert.strictEqual(fs.readFileSync(first.statePath, "utf8"), saved);
  });

  test("Watch mode error state: nothing is saved and the next start is a full build", async (t) => {
    let dir = createProject("watch-error");
    let first = await build(dir, { runMode: "watch" });
    t.after(() => fs.rmSync(first.statePath, { force: true }));
    await first.elev.close();

    let second = await build(dir, { runMode: "watch" });
    await second.trigger("static.njk", "{% rendered %}{% if %}");
    t.assert.strictEqual(fs.existsSync(first.statePath), false);

    // Fixed by an incremental rebuild, which doesn’t record every template’s dependencies
    await second.trigger("static.njk", "{% rendered %}Static 2");
    await second.elev.close();
    t.assert.strictEqual(fs.existsSync(first.statePath), false);

    let third = await build(dir, { runMode: "watch" });
    t.assert.deepStrictEqual(third.rendered, ALL);
    await third.elev.close();
  });

  test("Templates that write nothing don’t render again", async (t) => {
    let dir = createProject("unwritten", {
      "css/_partial.css": "a {}",
      "css/main.css": "b {}",
    });
    let config = ($config) => {
      $config.addTemplateFormats("css");
      $config.addExtension("css", {
        outputFileExtension: "css",
        compile(inputContent, inputPath) {
          if (path.basename(inputPath).startsWith("_")) {
            return;
          }
          this.addDependencies(inputPath, [inputPath.replace("main.css", "_partial.css")]);
          return () => inputContent;
        },
      });
    };
    let first = await build(dir, { config });
    t.after(() => fs.rmSync(first.statePath, { force: true }));
    t.assert.strictEqual(fs.existsSync(path.join(dir, "_site/css/_partial.css")), false);

    let second = await build(dir, { config });
    t.assert.strictEqual(second.writeCount, 0);
  });
});
