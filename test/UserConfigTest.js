import test from "node:test";
import UserConfig from "../src/UserConfig.js";
import memoize from "../src/Util/MemoizeFunction.js";

test("Template Formats", (t) => {
  let userCfg = new UserConfig();

  t.assert.ok(!userCfg.templateFormats);

  userCfg.setTemplateFormats("njk,liquid");
  t.assert.deepStrictEqual(userCfg.templateFormats, "njk,liquid");

  // setting multiple times takes the last one
  userCfg.setTemplateFormats("njk,liquid,pug");
  userCfg.setTemplateFormats("njk,liquid");
  t.assert.deepStrictEqual(userCfg.templateFormats, "njk,liquid");
});

test("Template Formats (Arrays)", (t) => {
  let userCfg = new UserConfig();

  t.assert.ok(!userCfg.templateFormats);

  userCfg.setTemplateFormats(["njk", "liquid"]);
  t.assert.deepStrictEqual(userCfg.templateFormats, ["njk", "liquid"]);

  // setting multiple times takes the last one
  userCfg.setTemplateFormats(["njk", "liquid", "pug"]);
  userCfg.setTemplateFormats(["njk", "liquid"]);
  t.assert.deepStrictEqual(userCfg.templateFormats, ["njk", "liquid"]);
});

// more in TemplateConfigTest.js

test("Events", async (t) => {
  await new Promise((resolve) => {
    let userCfg = new UserConfig();
    userCfg.on("testEvent", function (arg1, arg2, arg3) {
      t.assert.strictEqual(arg1, "arg1");
      t.assert.strictEqual(arg2, "arg2");
      t.assert.strictEqual(arg3, "arg3");
      resolve();
    });

    userCfg.emit("testEvent", "arg1", "arg2", "arg3");
  });
});

test("Async Events", async (t) => {
  await new Promise((resolve) => {
    let userCfg = new UserConfig();
    let arg1;

    userCfg.on(
      "asyncTestEvent",
      (_arg1) =>
        new Promise((resolve) => {
          setTimeout(() => {
            arg1 = _arg1;
            resolve();
          }, 10);
        })
    );

    userCfg.emit("asyncTestEvent", "arg1").then(() => {
      t.assert.strictEqual(arg1, "arg1");
      resolve();
    });
  });
});

test("Add Collections", (t) => {
  let userCfg = new UserConfig();
  userCfg.addCollection("myCollection", function (collection) {});
  t.assert.deepStrictEqual(Object.keys(userCfg.getCollections()), ["myCollection"]);
});

test("Add Collections throws error on key collision", (t) => {
  let userCfg = new UserConfig();
  userCfg.addCollection("myCollectionCollision", function (collection) {});

  t.assert.throws(() => {
    userCfg.addCollection("myCollectionCollision", function (collection) {});
  });
});

test("Set manual Pass-through File Copy (single call)", (t) => {
  let userCfg = new UserConfig();
  userCfg.addPassthroughCopy("img");

  t.assert.deepStrictEqual(userCfg.passthroughCopies["img"], {
    outputPath: true,
    copyOptions: {},
  });
});

test("Set manual Pass-through File Copy (chained calls)", (t) => {
  let userCfg = new UserConfig();
  userCfg
    .addPassthroughCopy("css")
    .addPassthroughCopy("js")
    .addPassthroughCopy({ "./src/static": "static" })
    .addPassthroughCopy({ "./src/empty": "./" });

  t.assert.deepStrictEqual(userCfg.passthroughCopies["css"], {
    outputPath: true,
    copyOptions: {},
  });
  t.assert.deepStrictEqual(userCfg.passthroughCopies["js"], {
    outputPath: true,
    copyOptions: {},
  });
  t.assert.deepStrictEqual(userCfg.passthroughCopies["./src/static"], {
    outputPath: "static",
    copyOptions: {},
  });
  t.assert.deepStrictEqual(userCfg.passthroughCopies["./src/empty"], {
    outputPath: "./",
    copyOptions: {},
  });
});

test("Pass-through File Copy accepts `import.meta.resolve` file URLs", (t) => {
  let userCfg = new UserConfig();
  let fileUrl = import.meta.resolve("./stubs/template-passthrough/img.jpg");
  let dirUrl = import.meta.resolve("./stubs/template-passthrough/static");
  let encodedUrl = import.meta.resolve("./stubs/with space/img.jpg");

  userCfg.addPassthroughCopy(fileUrl);
  userCfg.addPassthroughCopy([dirUrl]);
  userCfg.addPassthroughCopy({ [encodedUrl]: "img.jpg" });

  t.assert.deepStrictEqual(userCfg.passthroughCopies, {
    "test/stubs/template-passthrough/img.jpg": { outputPath: true, copyOptions: {} },
    "test/stubs/template-passthrough/static": { outputPath: true, copyOptions: {} },
    "test/stubs/with space/img.jpg": { outputPath: "img.jpg", copyOptions: {} },
  });
});

test("Pass-through File Copy accepts `file:` `URL` instances", (t) => {
  let userCfg = new UserConfig();
  let fileUrl = new URL(import.meta.resolve("./stubs/template-passthrough/img.jpg"));
  let dirUrl = new URL(import.meta.resolve("./stubs/template-passthrough/static"));

  userCfg.addPassthroughCopy(fileUrl);
  userCfg.addPassthroughCopy([dirUrl]);

  t.assert.deepStrictEqual(userCfg.passthroughCopies, {
    "test/stubs/template-passthrough/img.jpg": { outputPath: true, copyOptions: {} },
    "test/stubs/template-passthrough/static": { outputPath: true, copyOptions: {} },
  });
});

test("Pass-through File Copy throws on non-`file:` `URL` instances", (t) => {
  let userCfg = new UserConfig();
  let url = new URL("https://example.com/img.jpg");

  t.assert.throws(() => userCfg.addPassthroughCopy(url), { message: /`file:` protocol/ });
  t.assert.throws(() => userCfg.addPassthroughCopy([url]), { message: /`file:` protocol/ });
});

test("Set manual Pass-through File Copy (array)", (t) => {
  let userCfg = new UserConfig();
  userCfg.addPassthroughCopy(["img", "./src/**/*.css"], { dot: false });

  t.assert.deepStrictEqual(userCfg.passthroughCopies, {
    img: { outputPath: true, copyOptions: { dot: false } },
    "./src/**/*.css": { outputPath: true, copyOptions: { dot: false } },
  });
});

test("Set manual Pass-through File Copy (glob patterns)", (t) => {
  let userCfg = new UserConfig();
  userCfg.addPassthroughCopy({
    "./src/static/**/*": "renamed",
    "./src/markdown/*.md": "",
  });

  // does not exist
  t.assert.strictEqual(userCfg.passthroughCopies["css/**"], undefined);
  t.assert.strictEqual(userCfg.passthroughCopies["js/**"], undefined);

  // exists
  t.assert.deepStrictEqual(userCfg.passthroughCopies["./src/static/**/*"], {
    outputPath: "renamed",
    copyOptions: {},
  });
  t.assert.deepStrictEqual(userCfg.passthroughCopies["./src/markdown/*.md"], {
    outputPath: "",
    copyOptions: {},
  });
});

test("Set Template Formats (string)", (t) => {
  let userCfg = new UserConfig();
  userCfg.setTemplateFormats("njk, liquid");
  t.assert.deepStrictEqual(userCfg.templateFormats, "njk, liquid");
});

test("Set Template Formats (array)", (t) => {
  let userCfg = new UserConfig();
  userCfg.setTemplateFormats(["njk", "liquid"]);
  t.assert.deepStrictEqual(userCfg.templateFormats, ["njk", "liquid"]);
});

test("Set Template Formats (js passthrough copy)", (t) => {
  let userCfg = new UserConfig();
  userCfg.setTemplateFormats("njk, liquid, js");
  t.assert.deepStrictEqual(userCfg.templateFormats, "njk, liquid, js");
});

test("Set Template Formats (11ty.js)", (t) => {
  let userCfg = new UserConfig();
  userCfg.setTemplateFormats("njk, liquid, 11ty.js");
  t.assert.deepStrictEqual(userCfg.templateFormats, "njk, liquid, 11ty.js");
});

test("Add Template Formats", (t) => {
  let userCfg = new UserConfig();
  userCfg.addTemplateFormats("njk");
  userCfg.addTemplateFormats("webc");
  userCfg.addTemplateFormats("liquid");
  userCfg.addTemplateFormats("11ty.js");

  t.assert.deepStrictEqual(userCfg.templateFormatsAdded.sort(), ["11ty.js", "liquid", "njk", "webc"]);
});

test("Resolve plugin", async (t) => {
  let userConfig = new UserConfig();
  let plugin = await userConfig.resolvePlugin("@11ty/eleventy/html-base-plugin");
  t.assert.ok(typeof plugin === "function")
});

test("Resolve plugin (async import)", async (t) => {
  let userConfig = new UserConfig();
  let plugin = await userConfig.resolvePlugin("@11ty/eleventy/render-plugin");
  t.assert.ok(typeof plugin === "function")
});

test("Resolve plugin (invalid)", async (t) => {
  let userConfig = new UserConfig();
  let e;
  await t.assert.rejects(async() => {
    await userConfig.resolvePlugin("@11ty/eleventy/does-not-exist");
  }, (err) => {
  	e = err;
  	return true;
  });
  t.assert.ok(e.message.startsWith(`Invalid name "@11ty/eleventy/does-not-exist" passed to resolvePlugin.`));
});

test("Memoize filters (control)", (t) => {
  let userCfg = new UserConfig();
  let count = 0;
  userCfg.addFilter("increment", (num) => {
    count += num;
  });

  let increment = userCfg.getFilter("increment");
  increment(3);

  t.assert.strictEqual(count, 3);

  increment(3);
  t.assert.strictEqual(count, 6);
});

test("Memoize filters (memoized)", (t) => {
  let userCfg = new UserConfig();
  let count = 0;
  userCfg.addFilter("increment", memoize((num) => {
    count += num;
  }));

  let increment = userCfg.getFilter("increment");

  increment(1);
  increment(1);
  increment(1);
  t.assert.strictEqual(count, 1);

  increment(2);
  increment(2);
  increment(2);
  t.assert.strictEqual(count, 3);

  increment(3);
  increment(3);
  increment(3);
  increment(3);
  t.assert.strictEqual(count, 6);
});

test("Memoize async filters (memoized)", async (t) => {
  let userCfg = new UserConfig();
  let count = 0;

  userCfg.addFilter("increment", memoize(async (num) => {
    return new Promise(resolve => {
      setTimeout(() => {
        count += num;
        resolve(count);
      }, 50);
    });
  }));

  let increment = userCfg.getFilter("increment");
  await increment(1);
  await increment(1);
  await increment(1);
  t.assert.strictEqual(count, 1);

  await increment(2);
  await increment(2);
  await increment(2);
  t.assert.strictEqual(count, 3);

  await increment(3);
  await increment(3);
  await increment(3);
  await increment(3);
  t.assert.strictEqual(count, 6);
});

// JavaScript functions are included here for backwards compatibility https://github.com/11ty/eleventy/issues/3365
test("addJavaScriptFunction feeds into `getFilter` #3365", (t) => {
  let userCfg = new UserConfig();
  userCfg.addJavaScriptFunction("increment", num => num++);

  t.assert.strictEqual(typeof userCfg.getFilter("increment"), "function");
});

test("setPassthroughCopyOptions replaces earlier calls", (t) => {
  let userCfg = new UserConfig();
  userCfg.setPassthroughCopyOptions({ junk: true });
  userCfg.setPassthroughCopyOptions({ dot: false });

  t.assert.deepStrictEqual(userCfg.passthroughCopyOptions, { dot: false });
  t.assert.throws(() => userCfg.setPassthroughCopyOptions({ mode: "html-relative" }));
});

test("setConcurrency throws on zero or negative values", (t) => {
  let userCfg = new UserConfig();
  t.assert.throws(() => userCfg.setConcurrency(0), /must be greater than 0/);
  t.assert.throws(() => userCfg.setConcurrency(-1), /must be greater than 0/);
  t.assert.throws(() => userCfg.setConcurrency(NaN), /must be greater than 0/);

  userCfg.setConcurrency(2);
  t.assert.equal(userCfg.getConcurrency(), 2);
});

test("configureFeatures calls the matching set* methods", (t) => {
  let userCfg = new UserConfig();
  userCfg.configureFeatures({
    dynamicPermalinks: false,
    permalinkCollapseMatchingFolder: true,
    layoutResolution: false,
    useGitIgnore: false,
    useTemplateCache: false,
    watchJavaScriptDependencies: false,
    skipUnchangedWrites: false,
    freezeReservedData: false,
    freezeGlobalData: false,
    quietMode: true,
    dataDeepMerge: true,
    serverPassthroughCopyBehavior: "passthrough",
    liquidParameterParsing: "builtin",
  });

  t.assert.strictEqual(userCfg.dynamicPermalinks, false);
  t.assert.strictEqual(userCfg.permalinkCollapseMatchingFolder, true);
  t.assert.strictEqual(userCfg.layoutResolution, false);
  t.assert.strictEqual(userCfg.useGitIgnore, false);
  t.assert.strictEqual(userCfg.useTemplateCache, false);
  t.assert.strictEqual(userCfg.watchJavaScriptDependencies, false);
  t.assert.strictEqual(userCfg.skipUnchangedWrites, false);
  t.assert.strictEqual(userCfg.freezeReservedData, false);
  t.assert.strictEqual(userCfg.freezeGlobalData, false);
  t.assert.strictEqual(userCfg.quietMode, true);
  t.assert.strictEqual(userCfg.serverPassthroughCopyBehavior, "passthrough");
  t.assert.strictEqual(userCfg.liquid.parameterParsing, "builtin");
  t.assert.strictEqual(userCfg.features.collections, true);
});

test("configureFeatures keeps each setter’s validation", (t) => {
  let userCfg = new UserConfig();
  t.assert.throws(() => userCfg.configureFeatures({ liquidParameterParsing: "nope" }), {
    message: /setLiquidParameterParsing/,
  });
  t.assert.throws(() => userCfg.configureFeatures({ dataDeepMerge: false }), {
    message: /setDataDeepMerge/,
  });
  t.assert.throws(() => userCfg.configureFeatures({ inputDirectory: "src" }), {
    message: /Unknown feature/,
  });
});

test("hasConfigureFeature", (t) => {
  let userCfg = new UserConfig();
  t.assert.strictEqual(userCfg.hasConfigureFeature("collections"), true);
  t.assert.strictEqual(userCfg.hasConfigureFeature("incrementalDiskCache"), true);
  t.assert.strictEqual(userCfg.hasConfigureFeature("dataDeepMerge"), true);
  t.assert.strictEqual(userCfg.hasConfigureFeature("inputDirectory"), false);
  t.assert.strictEqual(userCfg.hasConfigureFeature("toString"), false);
});

test("setServerOptions merges `onRequest` routes and `middleware` from each call", (t) => {
  let userCfg = new UserConfig();
  let pluginRoute = () => "plugin";
  let pluginMiddleware = () => {};
  let userRoute = () => "user";
  let userMiddleware = () => {};
  userCfg.setServerOptions({ onRequest: { "/plugin": pluginRoute }, middleware: [pluginMiddleware] });
  userCfg.setServerOptions({ onRequest: { "/user": userRoute }, middleware: [userMiddleware] });

  t.assert.deepStrictEqual(userCfg.serverOptions.onRequest, { "/plugin": pluginRoute, "/user": userRoute });
  t.assert.deepStrictEqual(userCfg.serverOptions.middleware, [pluginMiddleware, userMiddleware]);
});

test("reset clears template engines and experimental flags", (t) => {
  let userCfg = new UserConfig();
  userCfg.setHtmlTemplateEngine("njk");
  userCfg.setMarkdownTemplateEngine("njk");
  userCfg.addExperimentalBehavior("example");

  userCfg.reset();

  t.assert.strictEqual(userCfg.htmlTemplateEngine, undefined);
  t.assert.strictEqual(userCfg.markdownTemplateEngine, undefined);
  t.assert.deepStrictEqual(userCfg.getMergingConfigObject().experimentalFlags, []);
});
