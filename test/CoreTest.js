import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import lodash from "@11ty/lodash-custom";
import { z } from "zod";
import { fromZodError } from "zod-validation-error";
import { marked } from "marked";
import nunjucks from "@11ty/nunjucks";
import * as sass from "sass";

import Eleventy, { HtmlBasePlugin } from "../src/Core.js";
import TemplateContent from "../src/TemplateContent.js";
import TemplateMap from "../src/TemplateMap.js";
import TemplateConfig from "../src/TemplateConfig.js";
import { getCreatedTimestamp, getUpdatedTimestamp } from "../src/Util/Git.js";
import { spawnAsync } from "../src/Util/spawn.js";
import PathNormalizer from "../src/Util/PathNormalizer.js";
import { normalizeNewLines } from "./Util/normalizeNewLines.js";
import { isTypeScriptSupported } from "../src/Util/TypeScriptFeatureTest.cjs";
import { deleteDirectory } from "./_testHelpers.js";

const lodashGet = lodash.get;

test("Eleventy, defaults inherit from config", async (t) => {
  let elev = new Eleventy();

  let $config = new TemplateConfig();
  await $config.init();

  await elev.initializeConfig();
  let config = $config.getConfig();

  t.assert.ok(elev.input);
  t.assert.ok(elev.outputDir);
  t.assert.strictEqual(config.dir.input, ".");
  t.assert.strictEqual(elev.input, "./");
  t.assert.strictEqual(config.dir.output, "_site");
  t.assert.strictEqual(elev.outputDir, "./_site/");
});

test("Eleventy, null output directory should default to _site", async (t) => {
  let elev = new Eleventy(".", null);

  let $config = new TemplateConfig();
  await $config.init();

  await elev.initializeConfig();
  let config = $config.getConfig();

  t.assert.strictEqual(config.dir.input, ".");
  t.assert.strictEqual(elev.input, "./");
  t.assert.strictEqual(config.dir.output, "_site");
  t.assert.strictEqual(elev.outputDir, "./_site/");
});

test("Eleventy, get version", (t) => {
  let elev = new Eleventy();

  t.assert.ok(elev.getVersion());
});

test("Eleventy, get help", (t) => {
  let elev = new Eleventy();

  t.assert.ok(elev.getHelp());
});

test("Eleventy, set is verbose (before config init)", async (t) => {
  let elev = new Eleventy();
  elev.setIsVerbose(true);

  await elev.initializeConfig();

  t.assert.strictEqual(elev.verboseMode, true);
});

test("Eleventy, set is verbose (after config init)", async (t) => {
  let elev = new Eleventy();

  await elev.initializeConfig();
  elev.setIsVerbose(true);

  t.assert.strictEqual(elev.verboseMode, true);
});

test("Eleventy set input/output", async (t) => {
  let elev = new Eleventy("./test/stubs", "./test/stubs/_site");

  t.assert.strictEqual(elev.input, "./test/stubs/");
  t.assert.strictEqual(elev.outputDir, "./test/stubs/_site/");

  await elev.init();
  t.assert.ok(elev.templateData);
  t.assert.ok(elev.writer);
});

test("process.env.ELEVENTY_*", async (t) => {
  delete process.env.ELEVENTY_ROOT;
  t.assert.ok(!process.env.ELEVENTY_ROOT);

  let elev = new Eleventy("./test/stubs", "./test/stubs/_site");
  await elev.init();
  t.assert.ok(process.env.ELEVENTY_ROOT);

  // all ELEVENTY_ env variables are also available on eleventy.env
  let globals = await elev.templateData.getInitialGlobalData();
  t.assert.ok(globals.eleventy.env.root);
});

test("process.env.BUILDAWESOME_*", async (t) => {
  delete process.env.BUILDAWESOME_ROOT;
  t.assert.ok(!process.env.BUILDAWESOME_ROOT);

  let elev = new Eleventy("./test/stubs", "./test/stubs/_site");
  await elev.init();
  t.assert.ok(process.env.BUILDAWESOME_ROOT);

  // all BUILDAWESOME_ env variables are also available on eleventy.env
  let globals = await elev.templateData.getInitialGlobalData();
  t.assert.ok(globals.eleventy.env.root);
});

test("Eleventy file watching", async (t) => {
  let elev = new Eleventy("./test/stubs", "./test/stubs/_site", {
    runMode: "watch" // required to spider deps
  });
  elev.setFormats("njk");
  elev.disableLogger();

  await elev.init();
  let globalData = await elev.templateData.getGlobalData();

  await elev.eleventyFiles.getFiles();
  await elev.startWatch();

  let { targets, ignores, projectIgnores } = await elev.getWatchedTargets();
  await elev.stopWatch();

  t.assert.deepStrictEqual(targets, [
    "./package.json",
    "./test/stubs/**/*.njk",
    "./test/stubs/_includes/**",
    "./test/stubs/_data/**",
    "./.gitignore",
    "./.eleventyignore",
    "./test/stubs/.eleventyignore",
    "./test/stubs/**/*.{json,data.mjs,data.cjs,data.js,data.mts,data.cts,data.ts,11tydata.mjs,11tydata.cjs,11tydata.js,11tydata.mts,11tydata.cts,11tydata.ts}",
    "./test/stubs/deps/dep1.cjs",
    "./test/stubs/deps/dep2.cjs",
  ]);

  t.assert.strictEqual(projectIgnores.includes("node_modules/**"), true);
  t.assert.strictEqual(ignores.includes("**/node_modules/**"), true);
  t.assert.strictEqual(ignores.includes("test/stubs/_site/**"), true);
  t.assert.strictEqual(ignores.includes("./.git/**"), true);
  // `.cache` becomes `.cache/**` when a build has left the directory on disk
  t.assert.strictEqual(projectIgnores.some((i) => i === ".cache" || i === ".cache/**"), true);
});

test("Eleventy file watching (don’t watch deps of passthrough copy .js files)", async (t) => {
  let elev = new Eleventy("./test/stubs-1325", "./test/stubs-1325/_site");
  elev.setFormats("11ty.js,js");
  elev.disableLogger();

  await elev.init();
  await elev.eleventyFiles.getFiles();
  await elev.startWatch();

  let paths = await elev.eleventyFiles.getWatchPathCache();
  await elev.stopWatch();

  t.assert.deepStrictEqual(paths, ["./test/stubs-1325/test.11ty.js"]);
});

test("Eleventy file watching (no JS dependencies)", async (t) => {
  let elev = new Eleventy("./test/stubs", "./test/stubs/_site", {
    config: $config => {
      $config.setWatchJavaScriptDependencies(false);
    }
  });
  elev.setFormats("njk");
  elev.disableLogger();

  await elev.init();
  await elev.startWatch();

  let { targets, ignores, projectIgnores } = await elev.getWatchedTargets();

  await elev.stopWatch();

  t.assert.deepStrictEqual(targets, [
    "./package.json",
    "./test/stubs/**/*.njk",
    "./test/stubs/_includes/**",
    "./test/stubs/_data/**",
    "./.gitignore",
    "./.eleventyignore",
    "./test/stubs/.eleventyignore",
    `./test/stubs/**/*.{json,data.mjs,data.cjs,data.js,data.mts,data.cts,data.ts,11tydata.mjs,11tydata.cjs,11tydata.js,11tydata.mts,11tydata.cts,11tydata.ts}`,
  ]);

  t.assert.strictEqual(projectIgnores.includes("node_modules/**"), true);
  t.assert.strictEqual(ignores.includes("**/node_modules/**"), true);
  t.assert.strictEqual(ignores.includes("test/stubs/_site/**"), true);
  t.assert.strictEqual(ignores.includes("./.git/**"), true);
  // `.cache` becomes `.cache/**` when a build has left the directory on disk
  t.assert.strictEqual(projectIgnores.some((i) => i === ".cache" || i === ".cache/**"), true);
});

test("Eleventy set input/output, one file input", async (t) => {
  let elev = new Eleventy("./test/stubs/index.html", "./test/stubs/_site");

  t.assert.strictEqual(elev.input, "./test/stubs/index.html");
  t.assert.strictEqual(elev.inputFile, "./test/stubs/index.html");
  t.assert.strictEqual(elev.inputDir, "./test/stubs/");
  t.assert.strictEqual(elev.outputDir, "./test/stubs/_site/");
});

test("Eleventy set input/output, one file input, deeper subdirectory", async (t) => {
  let elev = new Eleventy("./test/stubs/subdir/index.html", "./test/stubs/_site", {
		inputDir: "./test/stubs"
	});

  t.assert.strictEqual(elev.input, "./test/stubs/subdir/index.html");
  t.assert.strictEqual(elev.inputFile, "./test/stubs/subdir/index.html");
  t.assert.strictEqual(elev.inputDir, "./test/stubs/");
  t.assert.strictEqual(elev.outputDir, "./test/stubs/_site/");
});

test("Eleventy set input/output, one file input root dir", async (t) => {
  let elev = new Eleventy("./README.md", "./test/stubs/_site");

  t.assert.strictEqual(elev.input, "./README.md");
  t.assert.strictEqual(elev.inputFile, "./README.md");
  t.assert.strictEqual(elev.inputDir, "./");
  t.assert.strictEqual(elev.outputDir, "./test/stubs/_site/");
});

test("Eleventy set input/output, one file input root dir without leading dot/slash", async (t) => {
  let elev = new Eleventy("README.md", "./test/stubs/_site");

  t.assert.strictEqual(elev.input, "./README.md");
  t.assert.strictEqual(elev.inputDir, "./");
  t.assert.strictEqual(elev.outputDir, "./test/stubs/_site/");
});

test("Eleventy set input/output, one file input exitCode (script)", async (t) => {
  let previousExitCode = process.exitCode;
  let elev = new Eleventy("./test/stubs/exitCode/failure.njk", "./test/stubs/exitCode/_site", {
    source: "script",
  });
  elev.disableLogger();

  await t.assert.rejects(async () => {
    await elev.write();
  });

  // no change to the exit code when running script
  t.assert.strictEqual(process.exitCode, previousExitCode);
});

test("Eleventy set input/output, one file input exitCode (cli)", async (t) => {
  let previousExitCode = process.exitCode;
  let elev = new Eleventy("./test/stubs/exitCode/failure.njk", "./test/stubs/exitCode/_site", {
    source: "cli",
  });
  elev.disableLogger();

  let e;
  await t.assert.rejects(() => elev.write(), (err) => {
  	e = err;
  	return true;
  });

  t.assert.strictEqual(e.message, "Having trouble rendering njk template ./test/stubs/exitCode/failure.njk");

  t.assert.strictEqual(process.exitCode, 1);

  process.exitCode = previousExitCode;
});

test("setReporter config re-runs for each new user config", async (t) => {
  let elev = new Eleventy("./test/noop/", "./test/noop/_site");
  let configs = [];
  elev.setReporter({
    config(userConfig) {
      configs.push(userConfig);
    },
  });

  await elev.init();
  t.assert.strictEqual(configs.length, 1);

  await elev.resetConfig();
  await elev.init();
  t.assert.strictEqual(configs.length, 2);
  t.assert.notStrictEqual(configs[0], configs[1]);
});

test("Throwing buildawesome.aftererror listener does not mask the original error", async (t) => {
  let elev = new Eleventy("./test/stubs/exitCode/failure.njk", "./test/stubs/exitCode/_site", {
    source: "script",
    config: function ($config) {
      $config.on("buildawesome.aftererror", () => {
        throw new Error("Listener failure");
      });
    },
  });
  elev.disableLogger();

  let e;
  await t.assert.rejects(() => elev.toJSON(), (err) => {
  	e = err;
  	return true;
  });

  t.assert.strictEqual(e.message, "Having trouble rendering njk template ./test/stubs/exitCode/failure.njk");
});

function addToJsonTemplates($config) {
  $config.addTemplate("test.md", "# hi\n");
  $config.addTemplate("test2.liquid", `---
hi: hello
---
{{ hi }}`);
}

test("Eleventy to json", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", undefined, { config: addToJsonTemplates });
  elev.setIsVerbose(false);

  let result = await elev.toJSON();

  t.assert.deepStrictEqual(
    result.filter((entry) => entry.url === "/test/"),
    [
      {
        url: "/test/",
        inputPath: "./test/stubs-virtual-nowrite/test.md",
        outputPath: "./_site/test/index.html",
        rawInput: "# hi\n",
        content: "<h1>hi</h1>\n",
      },
    ]
  );
  t.assert.deepStrictEqual(
    result.filter((entry) => entry.url === "/test2/"),
    [
      {
        url: "/test2/",
        inputPath: "./test/stubs-virtual-nowrite/test2.liquid",
        outputPath: "./_site/test2/index.html",
        rawInput: "{{ hi }}",
        content: "hello",
      },
    ]
  );
});

test("Two Eleventies, two configs!!! (config used to be a global)", async (t) => {
  let elev1 = new Eleventy();
  await elev1.initializeConfig();

  t.assert.strictEqual(elev1.eleventyConfig, elev1.eleventyConfig);
  t.assert.strictEqual(elev1.config, elev1.config);
  delete elev1.config.uses;
  t.assert.strictEqual(JSON.stringify(elev1.config), JSON.stringify(elev1.config));

  let elev2 = new Eleventy();
  await elev2.initializeConfig();
  t.assert.notStrictEqual(elev1.eleventyConfig, elev2.eleventyConfig);
  elev1.config.benchmarkManager = null;
  elev2.config.benchmarkManager = null;
  delete elev2.config.uses;
  t.assert.strictEqual(JSON.stringify(elev1.config), JSON.stringify(elev2.config));
});

test("Config propagates to other instances correctly", async (t) => {
  let elev = new Eleventy();
  await elev.init();

  t.assert.strictEqual(elev.eleventyServe.config, elev.config);

  t.assert.strictEqual(elev.extensionMap.templateConfig, elev.eleventyConfig);
  t.assert.strictEqual(elev.passthroughManager.templateConfig, elev.eleventyConfig);
  t.assert.strictEqual(elev.eleventyFiles.templateConfig, elev.eleventyConfig);
  t.assert.strictEqual(elev.templateData.templateConfig, elev.eleventyConfig);
  t.assert.strictEqual(elev.writer.templateConfig, elev.eleventyConfig);
});

test("Eleventy programmatic API without init", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", undefined, { config: addToJsonTemplates });
  elev.setIsVerbose(false);

  let result = await elev.toJSON();

  t.assert.deepStrictEqual(
    result.filter((entry) => entry.url === "/test/"),
    [
      {
        url: "/test/",
        inputPath: "./test/stubs-virtual-nowrite/test.md",
        outputPath: "./_site/test/index.html",
        rawInput: "# hi\n",
        content: "<h1>hi</h1>\n",
      },
    ]
  );
  t.assert.deepStrictEqual(
    result.filter((entry) => entry.url === "/test2/"),
    [
      {
        url: "/test2/",
        inputPath: "./test/stubs-virtual-nowrite/test2.liquid",
        outputPath: "./_site/test2/index.html",
        rawInput: `{{ hi }}`,
        content: "hello",
      },
    ]
  );
});

test("Can Eleventy run two executeBuilds in parallel?", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", undefined, { config: addToJsonTemplates });
  elev.setIsVerbose(false);

  let p1 = elev.toJSON();
  let p2 = elev.toJSON();
  let [result1, result2] = await Promise.all([p1, p2]);

  let test1Result = [
    {
      url: "/test/",
      inputPath: "./test/stubs-virtual-nowrite/test.md",
      outputPath: "./_site/test/index.html",
      rawInput: "# hi\n",
      content: "<h1>hi</h1>\n",
    },
  ];

  let test2Result = [
    {
      url: "/test2/",
      inputPath: "./test/stubs-virtual-nowrite/test2.liquid",
      outputPath: "./_site/test2/index.html",
      rawInput: "{{ hi }}",
      content: "hello",
    },
  ];

  t.assert.deepStrictEqual(
    result1.filter((entry) => entry.url === "/test/"),
    test1Result
  );
  t.assert.deepStrictEqual(
    result1.filter((entry) => entry.url === "/test2/"),
    test2Result
  );

  t.assert.deepStrictEqual(
    result2.filter((entry) => entry.url === "/test/"),
    test1Result
  );
  t.assert.deepStrictEqual(
    result2.filter((entry) => entry.url === "/test2/"),
    test2Result
  );
});

test("Unicode in front matter `tags`, issue #670", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", "./test/stubs-virtual-nowrite/_site", {
    config: function ($config) {
      $config.addTemplate("content.njk", `---
tags:
  - Cañon City
---`);
      $config.addTemplate("index.njk", `{{ collections | length }},{% for key,item in collections %}{{ key }},{% endfor %}`);
    },
  });

  let results = await elev.toJSON();
  results.sort((a, b) => {
    if (a.inputPath > b.inputPath) {
      return -1;
    }
    return 1;
  });

  t.assert.strictEqual(results[0].content.trim(), "2,Cañon City,all,");
});

test("#142: date 'git Last Modified' populates page.date", async (t) => {
  let elev = new Eleventy("./test/stubs-142/", "./test/stubs-142/_site");

  let results = await elev.toJSON();
  let [result] = results;

  // Warning: this doesn’t test the validity of the function, only that it populates page.date.
  let timestamp = await getUpdatedTimestamp("./test/stubs-142/index.njk");
  t.assert.ok(result.content.trim());
  t.assert.ok(timestamp);
  t.assert.strictEqual(result.content.trim(), "" + timestamp);
});

test("git getUpdatedTimestamp returns undefined on nonexistent path", async (t) => {
  t.assert.strictEqual(await getUpdatedTimestamp("./test/invalid.invalid"), undefined);
});

test("#2167: Pagination with permalink: false", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", "./test/stubs-virtual-nowrite/_site", {
    config: function ($config) {
      $config.addTemplate("paginated.njk", `---
dropdown:
  - a
  - b
  - c
  - d
  - e
pagination:
  data: dropdown
  size: 1
permalink: false
---
`);
    },
  });
  elev.disableLogger();
  elev.setDryRun(true);

  let [,pages] = await elev.write();
  t.assert.strictEqual(pages.length, 0);

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 5);
});

test("Pagination over collection using eleventyComputed (liquid)", async (t) => {
  t.plan(5);
  let elev = new Eleventy(
    "./test/stubs-virtual-nowrite/",
    "./test/stubs-virtual-nowrite/_site",
    {
      config: function ($config) {
        $config.addTemplate("post.liquid", `---
tags: posts
---
No`);
        $config.addTemplate("test.liquid", `---
pagination:
  data: "collections.posts"
  size: 1
quotes:
  - The person that shared this is awesome
eleventyComputed:
  quote: "{{ quotes | selectRandomFromArray }}"
---
{{ quote }}`);
        $config.addFilter("selectRandomFromArray", (arr) => {
          t.assert.strictEqual(Array.isArray(arr), true);
          t.assert.deepStrictEqual(arr, ["The person that shared this is awesome"]);
          return arr[0];
        });
      },
    }
  );

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 2);
  let content = results.map((entry) => entry.content).sort();
  t.assert.strictEqual(content[0], "No");
  t.assert.strictEqual(content[1], "The person that shared this is awesome");
});

test("Pagination over collection using eleventyComputed (njk)", async (t) => {
  t.plan(5);
  let elev = new Eleventy(
    "./test/stubs-virtual-nowrite/",
    "./test/stubs-virtual-nowrite/_site",
    {
      config: function ($config) {
        $config.addTemplate("post.njk", `---
tags: posts
---
No`);
        $config.addTemplate("test.njk", `---
pagination:
  data: "collections.posts"
  size: 1
quotes:
  - The person that shared this is awesome
eleventyComputed:
  quote: "{{ quotes | selectRandomFromArray }}"
---
{{ quote }}`);
        $config.addFilter("selectRandomFromArray", (arr) => {
          t.assert.strictEqual(Array.isArray(arr), true);
          t.assert.deepStrictEqual(arr, ["The person that shared this is awesome"]);
          return arr[0];
        });
      },
    }
  );

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 2);
  let content = results.map((entry) => entry.content).sort();
  t.assert.strictEqual(content[0], "No");
  t.assert.strictEqual(content[1], "The person that shared this is awesome");
});

test("Paginated template uses proxy and global data", async (t) => {
  let elev = new Eleventy(
    "./test/proxy-pagination-globaldata/",
    "./test/proxy-pagination-globaldata/_site",
    {
      config: function ($config) {},
    }
  );

  let results = await elev.toJSON();
  let allContentMatches = results.filter((entry) => {
    return entry.content.trim() === "BANNER TEXT";
  });
  t.assert.strictEqual(results.length, allContentMatches.length);
});

test("Liquid shortcode with multiple arguments(issue #2348)", async (t) => {
  // NOTE issue #2348 was only active when you were processing multiple templates at the same time.

  let elev = new Eleventy("./test/stubs-virtual-nowrite/", "./test/stubs-virtual-nowrite/_site", {
    config: function ($config) {
      $config.addTemplate("templateWithLiquidShortcodeMultipleArguments.liquid", `---
layout: layout.liquid
---`);
      $config.addTemplate("templateWithLiquidShortcodeMultipleArguments-template2.liquid", `---
layout: layout.liquid
---`);
      $config.addTemplate("_includes/layout.liquid", `---
text: layout
url: "/mylayout"
---
{% simplelink text url text url text url %}
{% simplelink text, url, text, url, text, url %}`);
      $config.addShortcode("simplelink", function (...args) {
        return JSON.stringify(args);
      });
    },
  });

  let arr = ["layout", "/mylayout", "layout", "/mylayout", "layout", "/mylayout"];
  let str = normalizeNewLines(`${JSON.stringify(arr)}
${JSON.stringify(arr)}`);
  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 2);
  let content = results.map((entry) => entry.content).sort();
  t.assert.strictEqual(normalizeNewLines(content[0]), str);
  t.assert.strictEqual(normalizeNewLines(content[1]), str);
});

test("#2224: date 'git created' populates page.date", async (t) => {
  let elev = new Eleventy("./test/stubs-2224/", "./test/stubs-2224/_site");

  let results = await elev.toJSON();
  let [result] = results;

  // This doesn’t test the validity of the function, only that it populates page.date.
  let timestamp = await getCreatedTimestamp("./test/stubs-2224/index.njk");
  t.assert.ok(result.content.trim());
  t.assert.ok(timestamp);
  t.assert.strictEqual(result.content.trim(), "" + timestamp);
});

test("git getCreatedTimestamp returns undefined on nonexistent path", async (t) => {
  t.assert.strictEqual(await getCreatedTimestamp("./test/invalid.invalid"), undefined);
});

test("spawnAsync rejects when the command does not exist", async (t) => {
  await t.assert.rejects(spawnAsync("no-such-command-11ty-xyz", []), { code: "ENOENT" });
});

test("spawnAsync returns large multibyte output unchanged", async (t) => {
  let result = await spawnAsync(process.execPath, ["-e", "process.stdout.write('a' + 'é'.repeat(1e6))"]);
  t.assert.strictEqual(result === "a" + "é".repeat(1e6), true);
});

test("spawnAsync ignores stderr when the exit code is 0", async (t) => {
  let result = await spawnAsync(process.execPath, ["-e", "console.error('warning'); process.stdout.write('ok')"]);
  t.assert.strictEqual(result, "ok");
});

test("spawnAsync rejects on any non-zero exit code", async (t) => {
  await t.assert.rejects(spawnAsync(process.execPath, ["-e", "process.exit(128)"]), { code: 128 });
});

test("Does pathPrefix affect page URLs", async (t) => {
  let elev = new Eleventy("./README.md", "./_site", {
    config: function ($config) {
      return {
        pathPrefix: "/testdirectory/",
      };
    },
  });

  let results = await elev.toJSON();
  let [result] = results;
  t.assert.strictEqual(result.url, "/README/");
});

test("Improvements to custom template syntax APIs (includes a layout file) #2258", async (t) => {
  let elev = new Eleventy("./test/stubs-2258/", "./test/stubs-2258/_site", {
    configPath: "./test/stubs-2258/eleventy.config.cjs",
  });

  // Restore previous contents
  let includeFilePath = "./test/stubs-2258/_includes/_code.scss";
  let previousContents = `code {
  padding: 0.25em;
  line-height: 0;
}`;
  let newContents = `/* New content */`;

  fs.writeFileSync(includeFilePath, previousContents, "utf8");

  let results = await elev.toJSON();
  let caches = TemplateContent.getCaches(elev.eleventyConfig);

  t.assert.strictEqual(results.length, 1);
  t.assert.strictEqual(
    normalizeNewLines(results[0].content),
    `/* Banner */
${previousContents}

/* Comment */`
  );

  // Cache sizes are now bigger
  let sizesAfterBuild = [caches.input.size, caches.compile.size];
  t.assert.ok(sizesAfterBuild[0] > 0);
  t.assert.ok(sizesAfterBuild[1] > 0);

  let results2 = await elev.toJSON();
  t.assert.strictEqual(
    normalizeNewLines(results2[0].content),
    `/* Banner */
${previousContents}

/* Comment */`
  );

  // Cache sizes are unchanged from last build
  t.assert.deepStrictEqual([caches.input.size, caches.compile.size], sizesAfterBuild);

  fs.writeFileSync(includeFilePath, newContents, "utf8");

  // This also triggers that the file has changed in the event bus via setPreviousBuildModifiedFile
  elev.setIncrementalFiles(includeFilePath);

  let results3 = await elev.toJSON();
  t.assert.strictEqual(
    normalizeNewLines(results3[0].content),
    `/* Banner */
${newContents}
/* Comment */`
  );

  fs.writeFileSync(includeFilePath, previousContents, "utf8");
});

test("Internal event bus and template caches are scoped per instance #1910", async (t) => {
  let options = { configPath: "./test/stubs-2258/eleventy.config.cjs" };
  let elev1 = new Eleventy("./test/stubs-2258/", "./test/stubs-2258/_site", options);
  let elev2 = new Eleventy("./test/stubs-2258/", "./test/stubs-2258/_site", options);
  await elev1.toJSON();
  await elev2.toJSON();

  t.assert.notStrictEqual(elev1.eleventyConfig.eventBus, elev2.eleventyConfig.eventBus);

  let caches1 = TemplateContent.getCaches(elev1.eleventyConfig);
  let caches2 = TemplateContent.getCaches(elev2.eleventyConfig);
  t.assert.notStrictEqual(caches1, caches2);

  let size2 = caches2.input.size;
  t.assert.ok(size2 > 0);

  for (let inputPath of caches1.input.keys()) {
    elev1.eleventyConfig.eventBus.emit("buildawesome.resourcemodified", inputPath);
  }
  t.assert.strictEqual(caches1.input.size, 0);
  t.assert.strictEqual(caches2.input.size, size2);
});

test("`useLayouts: false` custom engine property #2830", async (t) => {
  let elev = new Eleventy("./test/stubs-2258-2830-skip-layouts/", "./test/stubs-2258-2830-skip-layouts/_site", {
    configPath: "./test/stubs-2258-2830-skip-layouts/eleventy.config.cjs",
  });

  let results = await elev.toJSON();

  t.assert.strictEqual(results.length, 1);
  t.assert.strictEqual(
    normalizeNewLines(results[0].content),
    `code {
  padding: 0.25em;
  line-height: 0;
}`
  );
});

test("Lodash get (for pagination data target) object key with spaces, issue #2851", (t) => {
  let data = {
    collections: {
      "tag with spaces": 2,
    },
  };
  t.assert.strictEqual(2, lodashGet(data, "collections['tag with spaces']"));

  // wow, this works huh?
  t.assert.strictEqual(2, lodashGet(data, "collections.tag with spaces"));

  let tm = new TemplateMap(new TemplateConfig());
  t.assert.strictEqual(tm.getTagTarget("collections.tag with spaces"), "tag with spaces");
  t.assert.strictEqual(tm.getTagTarget("collections['tag with spaces']"), "tag with spaces");
  t.assert.strictEqual(tm.getTagTarget('collections["tag with spaces"]'), "tag with spaces");
});

test("Eleventy tag collection with spaces in the tag name, issue #2851", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", "./test/stubs-virtual-nowrite/_site", {
    config: function ($config) {
      $config.addTemplate("paginated.njk", `---
pagination:
  data: "collections['tag with spaces']"
  size: 1
---
`);
      $config.addTemplate("content.njk", `---
tags: ['tag with spaces']
---`);
      $config.dataFilterSelectors.add("collections");
    },
  });
  elev.setIsVerbose(false);

  let result = await elev.toJSON();
  t.assert.deepStrictEqual(result.length, 2);
  t.assert.deepStrictEqual(result.length, result[0].data.collections.all.length);
  t.assert.deepStrictEqual(result[0].data.collections["tag with spaces"].length, 1);
});

test("this.eleventy on JavaScript template functions, issue #2790", async (t) => {
  t.plan(3);

  let elev = new Eleventy("./test/stubs-virtual-nowrite/", "./test/stubs-virtual-nowrite/_site", {
    config: function ($config) {
      $config.addTemplate("page.11ty.cjs", function ({ name }) {
        return `<p>${this.jsfunction(name)}</p>`;
      });
      $config.addJavaScriptFunction("jsfunction", function () {
        t.assert.ok(this.eleventy);
        return this.eleventy.generator.split(" ")[0];
      });
    },
  });
  let result = await elev.toJSON();
  t.assert.deepStrictEqual(result.length, 1);
  t.assert.deepStrictEqual(result[0].content, `<p>Eleventy</p>`);
});

test("this.buildawesome in filters", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.addFilter("ctx", function () {
        return this.buildawesome.generator.split(" ")[0];
      });
      $config.addTemplate("index.liquid", "{{ '' | ctx }}");
      $config.addTemplate("index.njk", "{{ '' | ctx }}", { permalink: "/njk/" });
      $config.addTemplate("index.11ty.js", function () { return this.ctx(); }, { permalink: "/js/" });
    },
  });
  let results = await elev.toJSON();
  t.assert.deepStrictEqual(results.map(({ content }) => content), ["Eleventy", "Eleventy", "Eleventy"]);
});

test("this.getData() in filters and shortcodes", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.addGlobalData("siteName", "Awesome");
      $config.addFilter("site", function () {
        return `${this.getData().siteName}-${this.getData().item}`;
      });
      $config.addShortcode("siteSc", function () {
        return `${this.getData().siteName}-${this.getData().item}`;
      });
      let pagination = { data: "items", size: 1, alias: "item" };
      let items = ["a", "b"];
      $config.addTemplate("liquid.liquid", "{{ '' | site }}|{% siteSc %}", { items, pagination, permalink: "/liquid/{{ item }}/" });
      $config.addTemplate("njk.njk", "{{ '' | site }}|{% siteSc %}", { items, pagination, permalink: "/njk/{{ item }}/" });
      $config.addTemplate("js.11ty.js", function () { return `${this.site()}|${this.siteSc()}`; }, { items, pagination, permalink: (data) => `/js/${data.item}/` });
    },
  });
  let results = await elev.toJSON();
  results.sort((a, b) => a.url.localeCompare(b.url));
  t.assert.deepStrictEqual(results.map(({ url, content }) => [url, content]), [
    ["/js/a/", "Awesome-a|Awesome-a"],
    ["/js/b/", "Awesome-b|Awesome-b"],
    ["/liquid/a/", "Awesome-a|Awesome-a"],
    ["/liquid/b/", "Awesome-b|Awesome-b"],
    ["/njk/a/", "Awesome-a|Awesome-a"],
    ["/njk/b/", "Awesome-b|Awesome-b"],
  ]);
});

test("this.page in Liquid filters with strictVariables", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.setLiquidOptions({ strictVariables: true });
      $config.addFilter("pageUrl", function () {
        return `${this.page.url}|${this.getData().title}`;
      });
      $config.addTemplate("index.liquid", "{{ '' | pageUrl }}", { title: "Hi" });
    },
  });
  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, "/|Hi");
});

test("Global data JS files should only execute once, issue #2753", async (t) => {
  let elev = new Eleventy("./test/stubs-2753", "./test/stubs-2753/_site", {
    config: function ($config) {},
  });
  let result = await elev.toJSON();
  t.assert.deepStrictEqual(result.length, 2);
  t.assert.deepStrictEqual(result[0].content, `1`);
  t.assert.deepStrictEqual(result[0].content, `1`);
});

function sortResultsBy(results, key = "content") {
  results.sort((a, b) => {
    if(a[key] < b[key]) {
      return -1;
    }
    if(b[key] < a[key]) {
      return 1;
    }
    return 0;
  });
}

test("Access to raw input of file (toJSON), issue #1206", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", "./test/stubs-virtual-nowrite/_site", {
    config: function ($config) {
      $config.addTemplate("page1.njk", `---
tags: tag1
---
This is the first template.{{ page.rawInput }}`);
      $config.addTemplate("page2.njk", `This is the second template.{{ collections.tag1[0].rawInput }}`);
    },
  });
  let results = await elev.toJSON();
  sortResultsBy(results, "content");

  t.assert.deepStrictEqual(results.length, 2);
  t.assert.deepStrictEqual(results[0].content, `This is the first template.This is the first template.{{ page.rawInput }}`);
  t.assert.deepStrictEqual(results[0].rawInput, `This is the first template.{{ page.rawInput }}`);
  t.assert.deepStrictEqual(results[1].content, `This is the second template.This is the first template.{{ page.rawInput }}`);
  t.assert.deepStrictEqual(results[1].rawInput, `This is the second template.{{ collections.tag1[0].rawInput }}`);
});

// Warning: this test writes to the file system
test("Access to raw input of file (dryRun), issue #1206", async (t) => {
  let elev = new Eleventy("./test/stubs-1206", "./test/stubs-1206/_site", {
    config: function ($config) {},
  });
  elev.disableLogger();

  let [,results] = await elev.write();
  sortResultsBy(results, "content");

  t.assert.deepStrictEqual(results.length, 2);
  t.assert.deepStrictEqual(results[0].content, `This is the first template.This is the first template.{{ page.rawInput }}`);
  t.assert.deepStrictEqual(results[0].rawInput, `This is the first template.{{ page.rawInput }}`);
  t.assert.deepStrictEqual(results[1].content, `This is the second template.This is the first template.{{ page.rawInput }}`);
  t.assert.deepStrictEqual(results[1].rawInput, `This is the second template.{{ collections.tag1[0].rawInput }}`);

	deleteDirectory("./test/stubs-1206/_site/");
});

test("buildawesome.before and buildawesome.after share a new buildId per build", async (t) => {
  let ids = [];
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    config: function ($config) {
      $config.on("buildawesome.before", arg => {
        ids.push(arg.buildId);
      });
      $config.on("buildawesome.after", arg => {
        t.assert.strictEqual(arg.buildId, ids.at(-1));
      });
    },
  });

  await elev.toJSON();
  await elev.toJSON();

  t.assert.strictEqual(ids.length, 2);
  t.assert.match(ids[0], /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/);
  t.assert.notStrictEqual(ids[0], ids[1]);
  t.assert.strictEqual(elev.buildId, ids[1]);
});

test("{eleventy,buildawesome}.before and {eleventy,buildawesome}.after Event Arguments, directories", async (t) => {
  t.plan(12);
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    config: function ($config) {
      $config.on("eleventy.before", arg => {
        t.assert.strictEqual(arg.inputDir, "./test/noop/");
        t.assert.strictEqual(arg.directories.input, "./test/noop/");
        t.assert.strictEqual(arg.directories.includes, "./test/noop/_includes/");
      })
      $config.on("buildawesome.before", arg => {
        t.assert.strictEqual(arg.inputDir, "./test/noop/");
        t.assert.strictEqual(arg.directories.input, "./test/noop/");
        t.assert.strictEqual(arg.directories.includes, "./test/noop/_includes/");
      })
      $config.on("eleventy.after", arg => {
        t.assert.strictEqual(arg.inputDir, "./test/noop/");
        t.assert.strictEqual(arg.directories.input, "./test/noop/");
        t.assert.strictEqual(arg.directories.includes, "./test/noop/_includes/");
      })
      $config.on("buildawesome.after", arg => {
        t.assert.strictEqual(arg.inputDir, "./test/noop/");
        t.assert.strictEqual(arg.directories.input, "./test/noop/");
        t.assert.strictEqual(arg.directories.includes, "./test/noop/_includes/");
      })
    },
  });

  let results = await elev.toJSON();
});

test("{eleventy,buildawesome}.before and {eleventy,buildawesome}.after Event Arguments, dryRun default", async (t) => {
  t.plan(4);
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    config: function ($config) {
      $config.on("eleventy.before", arg => {
        t.assert.strictEqual(arg.dryRun, false);
      })
      $config.on("buildawesome.before", arg => {
        t.assert.strictEqual(arg.dryRun, false);
      })
      $config.on("eleventy.after", arg => {
        t.assert.strictEqual(arg.dryRun, false);
      })
      $config.on("buildawesome.after", arg => {
        t.assert.strictEqual(arg.dryRun, false);
      })
    },
  });

  let results = await elev.toJSON();
});

test("{eleventy,buildawesome}.before and {eleventy,buildawesome}.after Event Arguments, dryRun enabled", async (t) => {
  t.plan(4);
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    dryRun: true,
    config: function ($config) {
      $config.on("eleventy.before", arg => {
        t.assert.strictEqual(arg.dryRun, true);
      })
      $config.on("buildawesome.before", arg => {
        t.assert.strictEqual(arg.dryRun, true);
      })
      $config.on("eleventy.after", arg => {
        t.assert.strictEqual(arg.dryRun, true);
      })
      $config.on("buildawesome.after", arg => {
        t.assert.strictEqual(arg.dryRun, true);
      })
    },
  });

  let results = await elev.toJSON();
});

test("buildawesome.after fires sequentially setting eventEmitterMode 'sequential'", async (t) => {
  let reachFirst;
  const firstReached = new Promise(resolve => reachFirst = resolve)
  let next;
  const firstResult = new Promise(resolve => next = resolve)
  let secondCalled = false;
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    config: function (configApi) {
      configApi.setEventEmitterMode('sequential')
      configApi.on("buildawesome.after", arg => {
        reachFirst()
        return firstResult;
      })
      configApi.on("buildawesome.after", arg => {
        secondCalled = true;
      })
    },
  });
  const resultPromise = elev.toJSON();
  await firstReached;
  t.assert.strictEqual(secondCalled, false)
  next()
  await 'microtask'
  t.assert.strictEqual(secondCalled, true)
  await resultPromise;
})

test("setInputDirectory config method #1503", async (t) => {
  t.plan(5);
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    config: function ($config) {
      $config.setInputDirectory("./test/noop2/");

      $config.on("buildawesome.before", arg => {
        t.assert.strictEqual(arg.directories.input, "./test/noop2/");
        t.assert.strictEqual(arg.directories.includes, "./test/noop2/_includes/");
        t.assert.strictEqual(arg.directories.data, "./test/noop2/_data/");
        t.assert.strictEqual(arg.directories.layouts, undefined);
        t.assert.strictEqual(arg.directories.output, "./test/noop/_site/");
      })
    },
  });

  let results = await elev.toJSON();
});

test("setDirectoriesRelativeTo config method", async (t) => {
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    config: function ($config) {
      $config.setDirectoriesRelativeTo(".");
      $config.setIncludesDirectory("test/stubs/_includes");
      $config.setDataDirectory("test/stubs/_data");
      $config.addTemplate("index.liquid", `{% include "included.liquid" %} {{ globalData.datakey1 }}`);

      $config.on("buildawesome.before", arg => {
        t.assert.strictEqual(arg.directories.input, "./test/noop/");
        t.assert.strictEqual(arg.directories.includes, "./test/stubs/_includes/");
        t.assert.strictEqual(arg.directories.data, "./test/stubs/_data/");
        t.assert.strictEqual(arg.directories.layouts, undefined);
      })
    },
  });

  let [result] = await elev.toJSON();
  t.assert.strictEqual(result.content.trim(), "This is an include. datavalue1");
});

test("setDirectoriesRelativeTo only supports \".\"", async (t) => {
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    config: function ($config) {
      $config.setDirectoriesRelativeTo("src");
    },
  });

  await t.assert.rejects(elev.toJSON(), err => {
    let messages = [];
    for (let e = err; e; e = e.cause) messages.push(e.message);
    return messages.some(m => m.includes('Only "." (the project root) is supported.'));
  });
});

test("setIncludesDirectory config method #1503", async (t) => {
  t.plan(5);
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    config: function ($config) {
      $config.setIncludesDirectory("myincludes");

      $config.on("buildawesome.before", arg => {
        t.assert.strictEqual(arg.directories.input, "./test/noop/");
        t.assert.strictEqual(arg.directories.includes, "./test/noop/myincludes/");
        t.assert.strictEqual(arg.directories.data, "./test/noop/_data/");
        t.assert.strictEqual(arg.directories.layouts, undefined);
        t.assert.strictEqual(arg.directories.output, "./test/noop/_site/");
      })
    },
  });

  let results = await elev.toJSON();
});

test("setDataDirectory config method #1503", async (t) => {
  t.plan(5);
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    config: function ($config) {
      $config.setDataDirectory("data");

      $config.on("buildawesome.before", arg => {
        t.assert.strictEqual(arg.directories.input, "./test/noop/");
        t.assert.strictEqual(arg.directories.includes, "./test/noop/_includes/");
        t.assert.strictEqual(arg.directories.data, "./test/noop/data/");
        t.assert.strictEqual(arg.directories.layouts, undefined);
        t.assert.strictEqual(arg.directories.output, "./test/noop/_site/");
      })
    },
  });

  let results = await elev.toJSON();
});

test("setLayoutsDirectory config method #1503", async (t) => {
  t.plan(5);
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    config: function ($config) {
      $config.setLayoutsDirectory("layouts");

      $config.on("buildawesome.before", arg => {
        t.assert.strictEqual(arg.directories.input, "./test/noop/");
        t.assert.strictEqual(arg.directories.includes, "./test/noop/_includes/");
        t.assert.strictEqual(arg.directories.data, "./test/noop/_data/");
        t.assert.strictEqual(arg.directories.layouts, "./test/noop/layouts/");
        t.assert.strictEqual(arg.directories.output, "./test/noop/_site/");
      })
    },
  });

  let results = await elev.toJSON();
});

test("setInputDirectory config method #1503 in a plugin throws error", async (t) => {
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    config: function ($config) {
      $config.addPlugin(() => {
        $config.setInputDirectory("./test/noop2/");
      });
    },
  });

  await t.assert.rejects(() => elev.toJSON(), {
    // The `set*Directory` configuration API methods are not yet allowed in plugins.
    message: "Error processing a plugin",
  });
});

test("Accepts absolute paths for input and output", async (t) => {
  let input = path.resolve("./test/noop/");
  let output = path.resolve("./test/noop/_site");

  let elev = new Eleventy(input, output);

  let results = await elev.toJSON();

  // trailing slashes are expected
  t.assert.strictEqual(PathNormalizer.normalizeSeperator(elev.directories.input), PathNormalizer.normalizeSeperator("./test/noop/"));
  t.assert.strictEqual(PathNormalizer.normalizeSeperator(elev.directories.includes), PathNormalizer.normalizeSeperator("./test/noop/_includes/"));
  t.assert.strictEqual(PathNormalizer.normalizeSeperator(elev.directories.data), PathNormalizer.normalizeSeperator("./test/noop/_data/"));
  t.assert.strictEqual(elev.directories.layouts, undefined);
  t.assert.strictEqual(PathNormalizer.normalizeSeperator(elev.directories.output), PathNormalizer.normalizeSeperator("./test/noop/_site/"));
});

test("Accepts absolute paths urls for input and output, results output #3805", async (t) => {
  let input = path.resolve("./test/stubs-absolute/test.md");
  let output = path.resolve("./test/stubs-absolute/_site");
  let elev = new Eleventy(input, output);

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
});

test("Accepts absolute paths urls for input and output and a virtual template, results output #3805", async (t) => {
  let input = path.resolve("./test/noop/");
  let output = path.resolve("./test/noop/_site");
  let elev = new Eleventy(input, output, {
    config: $config => {
      $config.addTemplate("index.md", `# Title`)
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
});

test("Eleventy config export (ESM)", async (t) => {
  t.plan(5);
  let elev = new Eleventy("test/stubs/cfg-directories-export", null, {
    configPath: "./test/stubs/cfg-directories-export/eleventy.config.js",
    config: function (configApi) {
      configApi.on("buildawesome.after", arg => {
        t.assert.strictEqual(arg.directories.input, "./src/");
        t.assert.strictEqual(arg.directories.includes, "./src/myincludes/");
        t.assert.strictEqual(arg.directories.data, "./src/mydata/");
        t.assert.strictEqual(arg.directories.layouts, undefined);
        t.assert.strictEqual(arg.directories.output, "./dist/");
      })
    },
  });

  let result = await elev.toJSON();
});

test("Eleventy config export (CommonJS)", async (t) => {
  t.plan(5);
  let elev = new Eleventy("test/stubs/cfg-directories-export-cjs", null, {
    configPath: "./test/stubs/cfg-directories-export-cjs/eleventy.config.cjs",
    config: function (configApi) {
      configApi.on("buildawesome.after", arg => {
        t.assert.strictEqual(arg.directories.input, "./src/");
        t.assert.strictEqual(arg.directories.includes, "./src/myincludes2/");
        t.assert.strictEqual(arg.directories.data, "./src/mydata2/");
        t.assert.strictEqual(arg.directories.layouts, undefined);
        t.assert.strictEqual(arg.directories.output, "./dist2/");
      })
    },
  });

  let result = await elev.toJSON();
});

test("Eleventy setting reserved data throws error (eleventy)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplate("index.html", `---
eleventy:
  key1: NOOOOO
---`);
    }
  });
  elev.disableLogger();

  let e;
  await t.assert.rejects(() => elev.toJSON(), (err) => {
  	e = err;
  	return true;
  });
  t.assert.strictEqual(e.message, 'You attempted to set one of Build Awesome’s reserved data property names: eleventy. You can opt-out of this behavior with `$config.setFreezeReservedData(false)` or rename/remove the property in your data cascade that conflicts with reserved property names (e.g. `buildawesome`, `eleventy`, `pkg`, and others). Learn more: https://v3.11ty.dev/docs/data-eleventy-supplied/');

  t.assert.deepStrictEqual(e.reservedNames, ["eleventy"]);
});

test("Eleventy setting reserved data throws error (pkg)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplate("index.html", `---
pkg:
  myOwn: OVERRIDE
---`);
    }
  });
  elev.disableLogger();

  let e;
  await t.assert.rejects(() => elev.toJSON(), (err) => {
  	e = err;
  	return true;
  });
  t.assert.strictEqual(e.message, 'You attempted to set one of Build Awesome’s reserved data property names: pkg. You can opt-out of this behavior with `$config.setFreezeReservedData(false)` or rename/remove the property in your data cascade that conflicts with reserved property names (e.g. `buildawesome`, `eleventy`, `pkg`, and others). Learn more: https://v3.11ty.dev/docs/data-eleventy-supplied/');

  t.assert.deepStrictEqual(e.reservedNames, ["pkg"]);
});

test("Eleventy pagination works okay with reserved data throws (eleventy) Issue #3262", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplate("index.html", `---
pagination:
  data: "test"
  size: 1
test:
  - a
  - b
  - c
---
{{ eleventy.generator }}`);
    }
  });
  elev.disableLogger();

  let result = await elev.toJSON();
  t.assert.strictEqual(result.length, 3);
});

test("Eleventy setting reserved data throws error (page)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplate("index.html", `---
page: "My page value"
---`)
    }
  });
  elev.disableLogger();

  let e;
  await t.assert.rejects(() => elev.toJSON(), (err) => {
  	e = err;
  	return true;
  });
  t.assert.strictEqual(e.message, 'You attempted to set one of Build Awesome’s reserved data property names: page. You can opt-out of this behavior with `$config.setFreezeReservedData(false)` or rename/remove the property in your data cascade that conflicts with reserved property names (e.g. `buildawesome`, `eleventy`, `pkg`, and others). Learn more: https://v3.11ty.dev/docs/data-eleventy-supplied/');
});

test("Eleventy setting reserved data throws error (content)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplate("index.html", `---
content: "My page value"
---`)
    }
  });
  elev.disableLogger();

  await t.assert.rejects(() => elev.toJSON(), {
    message: 'You attempted to set one of Build Awesome’s reserved data property names: content. You can opt-out of this behavior with `$config.setFreezeReservedData(false)` or rename/remove the property in your data cascade that conflicts with reserved property names (e.g. `buildawesome`, `eleventy`, `pkg`, and others). Learn more: https://v3.11ty.dev/docs/data-eleventy-supplied/'
  });
});

test("Eleventy setting reserved data throws error (collections)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplate("index.html", `---
collections: []
---`)
    }
  });
  elev.disableLogger();

  await t.assert.rejects(() => elev.toJSON(), {
    message: 'You attempted to set one of Build Awesome’s reserved data property names: collections. You can opt-out of this behavior with `$config.setFreezeReservedData(false)` or rename/remove the property in your data cascade that conflicts with reserved property names (e.g. `buildawesome`, `eleventy`, `pkg`, and others). Learn more: https://v3.11ty.dev/docs/data-eleventy-supplied/'
  });
});

test("Eleventy setting pkg data is okay when pkg is remapped to parkour", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplate("index.html", `---
pkg:
  myOwn: OVERRIDE
---`);
    }
  });
  elev.disableLogger();

  await elev.initializeConfig({
    keys: {
      package: "parkour"
    }
  });

  // Remap successful
  t.assert.strictEqual(elev.eleventyConfig.config.keys.package, "parkour");

  let [result] = await elev.toJSON();
  t.assert.deepStrictEqual(result, {
    content: "",
    inputPath: "./test/stubs-virtual/index.html",
    outputPath: "./_site/index.html",
    rawInput: "",
    url: "/"
  });
});

test("Eleventy setting pkg data is okay when keys.package is false", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplate("index.html", `---
pkg:
  myOwn: OVERRIDE
---
{{ pkg.myOwn }}`);
    }
  });
  elev.disableLogger();

  await elev.initializeConfig({
    keys: {
      package: false
    }
  });

  // Remap successful
  t.assert.strictEqual(elev.eleventyConfig.config.keys.package, false);

  let [result] = await elev.toJSON();
  t.assert.deepStrictEqual(result, {
    content: "OVERRIDE",
    inputPath: "./test/stubs-virtual/index.html",
    outputPath: "./_site/index.html",
    rawInput: "{{ pkg.myOwn }}",
    url: "/"
  });
});

test("keys.tags false skips tag collections, #1254", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addCollection("custom", api => api.getAll().filter(item => item.data.tags?.includes("post")));
      configApi.addCollection("byTag", api => api.getFilteredByTag("post"));
      configApi.addTemplate("post.md", "", { tags: ["post"] });
      configApi.addTemplate("index.njk", `{% for name, items in collections %}{{ name }}:{{ items.length }},{% endfor %}`);
    }
  });
  elev.disableLogger();

  await elev.initializeConfig({
    keys: {
      tags: false
    }
  });

  let results = await elev.toJSON();
  let index = results.find(entry => entry.inputPath.endsWith("index.njk"));
  t.assert.strictEqual(index.content, "custom:1,byTag:0,all:2,");
});

test("keys.tags renamed creates collections from another key, #1254", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addCollection("byTag", api => api.getFilteredByTag("news"));
      configApi.addTemplate("post.md", "", { category: "news", tags: { custom: true } });
      configApi.addTemplate("index.njk", `{% for name, items in collections %}{{ name }}:{{ items.length }},{% endfor %}`);
    }
  });
  elev.disableLogger();

  await elev.initializeConfig({
    keys: {
      tags: "category"
    }
  });

  let results = await elev.toJSON();
  let index = results.find(entry => entry.inputPath.endsWith("index.njk"));
  t.assert.strictEqual(index.content, "news:1,byTag:1,all:2,");
});

test("keys.tags with a nested property throws, #1254", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/");
  elev.disableLogger();

  await t.assert.rejects(elev.initializeConfig({
    keys: {
      tags: "meta.tags"
    }
  }), {
    message: /Nested properties are not supported in `keys.tags`/
  });
});

test("Eleventy setting reserved data throws error (pkg remapped to parkour)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplate("index.html", `---
parkour:
  myOwn: OVERRIDE
---`);
    }
  });
  elev.disableLogger();

  await elev.initializeConfig({
    keys: {
      package: "parkour"
    }
  });

  // Remap successful
  t.assert.strictEqual(elev.eleventyConfig.config.keys.package, "parkour");

  let e;
  await t.assert.rejects(() => elev.toJSON(), (err) => {
  	e = err;
  	return true;
  });
  t.assert.strictEqual(e.message, 'You attempted to set one of Build Awesome’s reserved data property names: parkour. You can opt-out of this behavior with `$config.setFreezeReservedData(false)` or rename/remove the property in your data cascade that conflicts with reserved property names (e.g. `buildawesome`, `eleventy`, `pkg`, and others). Learn more: https://v3.11ty.dev/docs/data-eleventy-supplied/');

  t.assert.deepStrictEqual(e.reservedNames, ["parkour"]);
});

test("Eleventy data schema (success) #879", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplate("index1.html", "", {
        draft: true,
        eleventyDataSchema: function(data) {
          if(typeof data.draft !== "boolean") {
            throw new Error("Invalid data type for draft.");
          }
        }
      });

      configApi.addTemplate("index2.html", "", {
        draft: true,
        eleventyDataSchema: function(data) {
          if(typeof data.draft !== "boolean") {
            throw new Error("Invalid data type for draft.");
          }
        }
      });
    }
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 2);
});

test("Eleventy data schema (fails) #879", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplate("index1.html", "", {
        draft: 1,
        eleventyDataSchema: function(data) {
          if(typeof data.draft !== "boolean") {
            throw new Error("Invalid data type for draft.");
          }
        }
      });
    }
  });
  elev.disableLogger();

  let e;
  await t.assert.rejects(() => elev.toJSON(), (err) => {
  	e = err;
  	return true;
  });
  t.assert.strictEqual(e.message, 'Error in the data schema for: ./test/stubs-virtual/index1.html (via `buildawesomeDataSchema` or `eleventyDataSchema`)');

  t.assert.strictEqual(e.cause.toString(), "Error: Invalid data type for draft.");
});

test("Eleventy data schema (fails, using zod) #879", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplate("index1.html", "", {
        draft: 1,
        eleventyDataSchema: function(data) {
          let result = z.object({
            draft: z.boolean().or(z.undefined()),
          }).safeParse(data);

          if(result.error) {
            throw fromZodError(result.error);
          }
        }
      });
    }
  });
  elev.disableLogger();

  let e;
  await t.assert.rejects(() => elev.toJSON(), (err) => {
  	e = err;
  	return true;
  });
  t.assert.strictEqual(e.message, 'Error in the data schema for: ./test/stubs-virtual/index1.html (via `buildawesomeDataSchema` or `eleventyDataSchema`)');

  t.assert.strictEqual(e.cause.toString(), 'Validation error: Invalid input: expected boolean, received number at "draft" or Invalid input: expected undefined, received number at "draft"');
});

test("Eleventy data schema has access to custom collections created via API #879", async (t) => {
  t.plan(2);
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addCollection("userCollection", function (collection) {
        return collection.getAll();
      });

      configApi.addTemplate("index1.html", "", {
        eleventyDataSchema: function(data) {
          t.assert.strictEqual(data.collections.userCollection.length, 1);
        }
      });
    }
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
});

test("Eleventy transforms filter (using collections and page override data)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    pathPrefix: "hi",
    config: configApi => {
      configApi.addPlugin(HtmlBasePlugin);

      configApi.addTemplate("index.html", `<img src="/test.png" alt="abc">`, { tags: "posts" });
      configApi.addTemplate("feed.njk", `{% for post in collections.posts %}{{ post.content | renderTransforms(post.page) | safe }}{% endfor %}`, {
        permalink: "feed.xml"
      });
    }
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 2);

  t.assert.strictEqual(results.filter(({inputPath}) => inputPath.endsWith("index.html"))[0].content, `<img src="/hi/test.png" alt="abc">`);
  t.assert.strictEqual(results.filter(({inputPath}) => inputPath.endsWith("feed.njk"))[0].content, `<img src="/hi/test.png" alt="abc">`);
});

test("Custom Markdown Render with permalink, Issue #2780", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addExtension("md", {
        compile: str => {
          return data => marked.parse(str);
        }
      });

      configApi.addTemplate("template.md", `# Markdown?`, { permalink: "/permalink.html" });
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
  t.assert.strictEqual(results[0].url, `/permalink.html`);
  t.assert.strictEqual(results[0].content.trim(), `<h1>Markdown?</h1>`);
});

test("Custom Markdown Render with permalink, Issue #2780 #3339", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplateFormats("markdown");
      configApi.addExtension("markdown", {
        key: "md"
      });

      configApi.addTemplate("filename-hi.markdown", `# Markdown?`, { permalink: "/{{ page.fileSlug }}.html" });
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
  t.assert.strictEqual(results[0].url, `/filename-hi.html`);
  t.assert.strictEqual(results[0].content.trim(), `<h1>Markdown?</h1>`);
});

test("Alias a custom template syntax registered after the alias, Issue #2827", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addTemplateFormats("foo,bar");
      configApi.addExtension("bar", { key: "foo" });
      configApi.addExtension("foo", { compile: (str) => () => `FOO(${str})` });

      configApi.addTemplate("index.bar", `hi`);
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
  t.assert.strictEqual(results[0].content, `FOO(hi)`);
});

test("Alias a custom template syntax added via plugin, Issue #2827", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addPlugin(pluginApi => {
        pluginApi.addTemplateFormats("foo");
        pluginApi.addExtension("foo", { compile: (str) => () => `FOO(${str})` });
      });
      configApi.addTemplateFormats("bar");
      configApi.addExtension("bar", { key: "foo" });

      configApi.addTemplate("index.bar", `hi`);
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
  t.assert.strictEqual(results[0].content, `FOO(hi)`);
});

test("Test input/output conflicts (input overwrites output), Issue #3327", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", "./test/stubs-virtual/", {
    config: configApi => {
      configApi.addTemplate("test.html", `# Markdown`, { permalink: "test.html" });
    }
  });
  elev.disableLogger();

  let e;
  await t.assert.rejects(async () => {
    await elev.toJSON();
  }, (err) => {
  	e = err;
  	return true;
  });
  t.assert.strictEqual(e.toString().startsWith("DuplicatePermalinkOutputError:"), true);
});

test("Test input/output conflicts (output overwrites another input), Issue #3327", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", "./test/stubs-virtual/", {
    config: configApi => {
      configApi.addTemplate("test.html", `# Markdown`);
      configApi.addTemplate("index.html", `# Markdown`, { permalink: "test.html" });
    }
  });
  elev.disableLogger();

  let e;
  await t.assert.rejects(async () => {
    await elev.toJSON();
  }, (err) => {
  	e = err;
  	return true;
  });
  t.assert.strictEqual(e.toString().startsWith("DuplicatePermalinkOutputError:"), true);
});

test("Eleventy data schema has access to custom collections created via API #613 #3345", async (t) => {

  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addCollection("userCollection", async function (collection) {
        let c = collection.getFilteredByTag("posts");
        for(let item of c) {
          const frontMatter = await item.template.read();
          frontMatter.content = `lol\n${frontMatter.content}`;
          item.template.frontMatter = frontMatter;
        }
        return c;
      });

      configApi.addTemplate("home.html", "{% for post in collections.userCollection %}{{ post.content }}{% endfor %}");
      configApi.addTemplate("post.html", "test", { tags: "posts" });
    }
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  let [home] = results.filter(item => item.url.endsWith("/home/"));
  t.assert.ok(home);
  t.assert.strictEqual(home.content, "test");
});

test("Custom Nunjucks syntax has shortcode with access to `this`, Issue #3310", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: configApi => {
      configApi.addShortcode("customized", function(argString) {
        return `${this.page.url}:${argString}:Custom Shortcode`;
      });

      let njkEnv = new nunjucks.Environment();

      function CustomExtension() {
        this.tags = ['customized'];

        this.parse = function(parser, nodes, lexer) {
          let args;
          let tok = parser.nextToken();
          args = parser.parseSignature(true, true);
          parser.advanceAfterBlockEnd(tok.value);
          return new nodes.CallExtension(this, "run", args);
        };

        this.run = function(context, argString) {
          let fn = configApi.augmentFunctionContext(
            configApi.getShortcode("customized"),
            {
              source: context.ctx,
              // lazy: false,
              // getter: (key, context) => context?.[key];
              // overwrite: true,
            }
          );

          return fn(argString);
        };
      }

      njkEnv.addExtension('CustomExtension', new CustomExtension());

      configApi.addTemplateFormats("njknew");

      configApi.addExtension("njknew", {
        compile: (str, inputPath) => {
          let tmpl = new nunjucks.Template(str, njkEnv, inputPath, false);
          return function(data) {
            return new Promise(function (resolve, reject) {
              tmpl.render(data, function (err, res) {
                if (err) {
                  reject(err);
                } else {
                  resolve(res);
                }
              });
            });
          }
        }
      });

      configApi.addTemplate("template.njknew", `<h1>{{ hello }}:{% customized "passed in" %}</h1>`, {
        hello: "goodbye"
      });
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
  t.assert.strictEqual(results[0].content.trim(), `<h1>goodbye:/template/:passed in:Custom Shortcode</h1>`);
});

test("Related to issue 3206: Does Nunjucks throwOnUndefined variables require normalizeContext to be a lazy get", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addShortcode("customized", function(argString) {
        return `${this.page.url}:Custom Shortcode`;
      });

      $config.setNunjucksEnvironmentOptions({
        throwOnUndefined: true,
      });

      $config.addTemplate("index.html", `HELLO{% customized %}:{{ page.url }}`);
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
  t.assert.strictEqual(results[0].content.trim(), `HELLO/:Custom Shortcode:/`);
});

test("#727: Error messaging when trying to use a missing layout", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addTemplate("index.html", `HELLO {{ page.url }}`, {
        layout: "does-not-exist.html",
      });
    }
  });
  elev.disableLogger();

  await t.assert.rejects(() => elev.toJSON(), {
    message: `Problem creating an Eleventy Layout for the "./test/stubs-virtual/index.html" template file.`
  });
});

test("#1419: Shortcode in a permalink", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addShortcode("shortcode", () => "url-slug");
      $config.addTemplate("index.njk", "", {
        permalink: "/{% shortcode %}/",
      });
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
  t.assert.strictEqual(results[0].url, `/url-slug/`);
});

test("#3373: Throw an error when explicit config path is not found.", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    configPath: "this-file-is-not-found.js"
  });

  let e;
  await t.assert.rejects(() => elev.toJSON(), (err) => {
  	e = err;
  	return true;
  });
  t.assert.strictEqual(e.message, "A configuration file was specified but not found: this-file-is-not-found.js");
});

test("Eleventy loader can force ESM mode", async (t) => {
  let elev = new Eleventy("./README.md", "./_site", {
    loader: "esm",
  });

  t.assert.strictEqual(elev.isEsm, true);
});

test("Eleventy loader can force CommonJS mode", async (t) => {
  let elev = new Eleventy("./README.md", "./_site", {
    loader: "cjs",
  });

  t.assert.strictEqual(elev.isEsm, false);
});

test("Truthy outputPath without a file extension now throws an error, issue #3399", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      // $config.configureErrorReporting({ allowMissingExtensions: true });
      $config.addTemplate("index.html", "", { permalink: "foo" })
    },
  });
  elev.disableLogger();

  await t.assert.rejects(() => elev.toJSON(), {
    // The `set*Directory` configuration API methods are not yet allowed in plugins.
    message: `The template at './test/stubs-virtual/index.html' attempted to write to './_site/foo' (via \`permalink\` value: 'foo'), which is a target on the file system that does not include a file extension.

You *probably* want to add a file extension to your permalink so that hosts will know how to correctly serve this file to web browsers. Without a file extension, this file may not be reliably deployed without additional hosting configuration (it won’t have a mime type) and may also cause local development issues if you later attempt to write to a subdirectory of the same name.

Learn more: https://v3.11ty.dev/docs/permalinks/#trailing-slashes

This is usually but not *always* an error so if you’d like to disable this error message, add \`eleventyAllowMissingExtension: true\` somewhere in the data cascade for this template or use \`$config.configureErrorReporting({ missingExtensions: "allow" });\` to disable this feature globally.`
  });
});

test("Truthy outputPath without a file extension can be ignored, issue #3399", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      // $config.configureErrorReporting({ allowMissingExtensions: true });
      $config.addTemplate("index.html", "", { permalink: "foo", eleventyAllowMissingExtension: true })
    },
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
  t.assert.strictEqual(results[0].url, "/foo");
});


test("Allow list for some file types without a file extension, issue #3399", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.addTemplate("index.html", "", { permalink: "/test/_redirects" })
    },
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
  t.assert.strictEqual(results[0].url, "/test/_redirects");
});

test("Truthy outputPath without a file extension error message is disabled, issue #3399", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.configureErrorReporting({ allowMissingExtensions: true });
      $config.addTemplate("index.html", "", { permalink: "foo" })
    },
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
});

test("permalink: false outputPath new error message won’t throw an error, issue #3399", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.addTemplate("index.html", "", { permalink: false })
    },
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
});

test("permalink on custom template lang, issue #3619", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.addGlobalData("permalink", () => {
        return (data) =>
          `/rewrite/${data.page.filePathStem}.${data.page.outputFileExtension}`;
      });

      $config.addTemplateFormats("scss");

      $config.addExtension("scss", {
        outputFileExtension: "css",
        compileOptions: {
    			permalink(inputContent, inputPath) {
    				return (data) => {
    					return `/testing/${data.permalink(data)}`;
    				}
    			}
    		},
        compile: function (str, inputPath) {
          // TODO declare data variables as SASS variables?
          return async function (data) {
            return new Promise(function (resolve, reject) {
              sass.render(
                {
                  data: str,
                  outFile: "test_this_is_to_not_write_a_file.css",
                },
                function (error, result) {
                  if (error) {
                    reject(error);
                  } else {
                    resolve(result.css.toString("utf8"));
                  }
                },
              );
            });
          };
        },
      });

      $config.addTemplate("index.scss", `html {
  color: red;
}`)
    },
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].url, "/testing/rewrite/index.css");
  t.assert.strictEqual(results[0].content, `html {
  color: red;
}`);
});

test("Template data throws error when tags is not an Array or String #1791", async (t) => {
  let elev = new Eleventy("./test/noop/", "./test/noop/_site", {
    config: function ($config) {
      $config.addTemplate("index.html", "", {
        tags: {"one": 1, "two": 2}
      });
    },
  });
  elev.disableLogger();

  await t.assert.rejects(() => elev.toJSON(), {
    // The `set*Directory` configuration API methods are not yet allowed in plugins.
    message: "String or Array expected for `tags` in virtual template: ./test/noop/index.html. Received: { one: 1, two: 2 }",
  });
});

test("sass docs on 11ty.dev, issue #408", async (t) => {
  let elev = new Eleventy("./test/stubs-408-sass/", undefined, {
    config: function ($config) {
      $config.addTemplateFormats("scss");

      $config.addExtension("scss", {
        outputFileExtension: "css",

        // opt-out of Eleventy Layouts
        useLayouts: false,

        compile: async function (inputContent, inputPath) {
          let parsed = path.parse(inputPath);
          if(parsed.name.startsWith("_")) {
            return;
          }

          let result = sass.compileString(inputContent, {
            loadPaths: [
              parsed.dir || ".",
              this.config.dir.includes
            ]
          });

          this.addDependencies(inputPath, result.loadedUrls);

          return async (data) => {
            return result.css;
          };
        },
      });
    },
  });
  elev.disableLogger();

   let results = await elev.toJSON();
   t.assert.strictEqual(results.length, 2);

   let code = results.filter(entry => entry.inputPath.endsWith("_code.scss"))[0];
   t.assert.strictEqual(code.url, "/_code.css");
   t.assert.strictEqual(code.content, undefined);

   let main = results.filter(entry => entry.inputPath.endsWith("style.scss"))[0];
   t.assert.strictEqual(main.url, "/style.css");
   t.assert.strictEqual(
    normalizeNewLines(main.content),
    `code {
  padding: 0.25em;
  line-height: 0;
}

/* Comment */`);
});

test("Use a date object for `date`, issue #3022", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.dataFilterSelectors.add("page.date");
      $config.addTemplate("index.html", "", { date: new Date() })
    },
  });
  elev.disableLogger();

 let results = await elev.toJSON();
 t.assert.strictEqual(results.length, 1);
 t.assert.ok(results[0].data.page.date instanceof Date);
});

test("Use a date object for `date` (js object front matter), issue #3022", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.dataFilterSelectors.add("page.date");
      $config.addTemplate("index.html", `---js
{
  date: new Date(),
}
---`);
    },
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
  t.assert.ok(results[0].data.page.date instanceof Date);
});

test("Use a date object for `date` (js front matter), issue #3022", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.dataFilterSelectors.add("page.date");
      $config.addTemplate("index.html", `---js
let date = new Date();
---`);
    },
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
  t.assert.ok(results[0].data.page.date instanceof Date);
});

test("Cleaner constructor args #3880", async (t) => {
  let elev = new Eleventy({
    input: "./test/stubs-virtual/",
    config: $config => {
      $config.addTemplate("index.md", `# Title`)
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
  t.assert.strictEqual(results[0].content.trim(), `<h1>Title</h1>`);
});

test("--pathprefix is available as $config.pathPrefix in the config callback #3439", async (t) => {
  let pathPrefix;
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    pathPrefix: "/hi/",
    config: $config => {
      pathPrefix = $config.pathPrefix;
    }
  });
  elev.disableLogger();
  await elev.init();

  t.assert.strictEqual(pathPrefix, "/hi/");
});

test("--formats is available as $config.templateFormats in the config callback #3440", async (t) => {
  let templateFormats;
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      templateFormats = $config.templateFormats;
    }
  });
  elev.setFormats("md,njk");
  elev.disableLogger();
  await elev.init();

  t.assert.deepStrictEqual(templateFormats, ["md", "njk"]);
  t.assert.deepStrictEqual(elev.config.templateFormats, ["md", "njk"]);
});

test("--formats=* still includes default formats #3440", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/");
  elev.setFormats("*");
  elev.disableLogger();
  await elev.init();

  t.assert.deepStrictEqual(elev.config.templateFormats, ["liquid", "md", "njk", "html", "11ty.js", "server.js"]);
});

test("--pathprefix is available as $config.pathPrefix in a config file #3439", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    pathPrefix: "/hi/",
    configPath: "./test/stubs/cfg-cli-sync/pathprefix.config.js",
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, "/hi/");
});

test("--formats is available as $config.templateFormats in a config file #3440", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    configPath: "./test/stubs/cfg-cli-sync/formats.config.js",
  });
  elev.setFormats("njk,md");
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, "njk,md");
});

test("--formats=* includes formats from setTemplateFormats in a config file #3440", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    configPath: "./test/stubs/cfg-cli-sync/formats-override.config.js",
  });
  elev.setFormats("*");
  elev.disableLogger();
  await elev.init();

  t.assert.deepStrictEqual(elev.config.templateFormats, ["njk", "liquid"]);
});

test(`Truthy outputPath without a file extension error message is disabled via missingExtensions: "allow"`, async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.configureErrorReporting({ missingExtensions: "allow" });
      $config.addTemplate("index.html", "", { permalink: "foo" })
    },
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 1);
});

test("Global data objects are shared across templates and copied on write", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addGlobalData("site", { meta: { title: "Global" }, nav: { home: "/" } });
      $config.addTemplate("a.njk", "{{ site.meta.title }} {{ site.meta.lang }}", { site: { meta: { lang: "en" } } });
      $config.addTemplate("b.njk", "{{ site.meta.title }} {{ site.meta.lang }}");
    }
  });

  let results = await elev.toJSON();
  results.sort((a, b) => a.inputPath.localeCompare(b.inputPath));
  t.assert.strictEqual(results[0].content, "Global en");
  t.assert.strictEqual(results[1].content, "Global ");

  let [a, b] = elev.writer.templateMap.getMap().sort((a, b) => a.inputPath.localeCompare(b.inputPath));
  t.assert.strictEqual(a.data.site.nav, b.data.site.nav);
  t.assert.notStrictEqual(a.data.site.meta, b.data.site.meta);
  t.assert.strictEqual(Object.isFrozen(b.data.site.meta), true);
  t.assert.throws(() => {
    "use strict";
    b.data.site.meta.title = "Mutated";
  });
});

test("Global data passed in by the user isn’t frozen in place", async (t) => {
  let site = { meta: { title: "Global" } };
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addGlobalData("site", site);
      $config.addTemplate("index.njk", "{{ site.meta.title }}");
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, "Global");
  t.assert.strictEqual(Object.isFrozen(site.meta), false);
  t.assert.strictEqual(Object.isFrozen(elev.writer.templateMap.getMap()[0].data.site.meta), true);
});

test("setFreezeGlobalData(false) gives each template its own mutable copy", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.setFreezeGlobalData(false);
      $config.addGlobalData("site", { nav: { home: "/" } });
      $config.addTemplate("a.njk", "a");
      $config.addTemplate("b.njk", "b");
    }
  });

  await elev.toJSON();
  let [a, b] = elev.writer.templateMap.getMap();
  t.assert.strictEqual(Object.isFrozen(a.data.site.nav), false);
  t.assert.notStrictEqual(a.data.site.nav, b.data.site.nav);
  a.data.site.nav.home = "/changed/";
  t.assert.strictEqual(b.data.site.nav.home, "/");
});
