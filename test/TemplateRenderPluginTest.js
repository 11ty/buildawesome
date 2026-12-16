import test from "node:test";

import {
  RenderPlugin,
  RenderFile as RenderPluginFile,
  RenderString as RenderPluginString,
  RenderManager,
} from "../src/Plugins/RenderPlugin.js";
import Eleventy from "../src/Core.js";

import { normalizeNewLines } from "./Util/normalizeNewLines.js";
import { getTemplateConfigInstance } from "./_testHelpers.js";

async function getTestOutput(input, configCallback = function () {}) {
  let elev = new Eleventy(input, "./_site/", {
    config: function ($config) {
      $config.addPlugin(RenderPlugin);
      configCallback($config);
    },
  });

  elev.setIsVerbose(false);

  // Careful with this!
  // elev.disableLogger();

  let result = await elev.toJSON();

  if (!result.length) {
    throw new Error(`No Eleventy JSON output found for input: ${input}`);
  }
  return result;
}

async function getTestOutputForTemplate(inputPath, content, configCallback = function () {}) {
  return getTestOutputForFile("./test/stubs-virtual-nowrite/", ($config) => {
    $config.addTemplate(inputPath, content);
    configCallback($config);
  });
}

async function getTestOutputForFile(inputFile, configCallback) {
  let result = await getTestOutput(inputFile, configCallback);
  let html = normalizeNewLines(result[0].content.trim());
  return html;
}

test("Use liquid in nunjucks", async (t) => {
  let html = await getTestOutputForTemplate("liquid.njk", `---
# Nunjucks
hi: nunjucksHi
argData:
  hi: liquidHi
  bye: liquidBye
---
{%- set nunjucksVar = 69 -%}
{{ hi }}
{{ nunjucksVar }}
{% renderTemplate "liquid", argData %}
{% assign liquidVar = 138 %}
* {{ hi }} test test {{ bye }} {{ liquidVar }}
{% endrenderTemplate %}
`);
  t.assert.strictEqual(
    html,
    `nunjucksHi
69


* liquidHi test test liquidBye 138`
  );
});

test("Use liquid+markdown in 11ty.js", async (t) => {
  let html = await getTestOutputForTemplate("liquid-md.11ty.cjs", class {
    data() {
      return {
        argData: {
          hi: "javascriptHi",
          bye: "javascriptBye",
        },
      };
    }

    async render(data) {
      return this.renderTemplate(
        `
# Markdown
{% assign t1 = 2 %}
* {{ t1 }}
`,
        "liquid,md",
        data.argData
      );
    }
  });
  t.assert.strictEqual(
    html,
    `<h1>Markdown</h1>
<ul>
<li>2</li>
</ul>`
  );
});

test("Use renderTemplate in server.js via the second argument to render", async (t) => {
  let html = await getTestOutputForTemplate("arrow.server.js", (data, { renderTemplate }) =>
    renderTemplate("{{ hi }} {{ page.url }}", "liquid", { hi: "liquidHi" })
  );
  t.assert.strictEqual(html, "liquidHi /arrow/");
});

test("Use nunjucks in 11ty.js", async (t) => {
  let html = await getTestOutputForTemplate("nunjucks.11ty.cjs", class {
    data() {
      return {
        argData: {
          hi: "javascriptHi",
          bye: "javascriptBye",
        },
      };
    }

    async render(data) {
      return this.renderTemplate(
        `
* {{ hi | reverse }}
`,
        "njk",
        data.argData
      );
    }
  });
  t.assert.strictEqual(html, `* iHtpircsavaj`);
});

// This is not yet supported and currently throws an error.
test.skip("Use 11ty.js in liquid", async (t) => {
  let html = await getTestOutputForTemplate("11tyjs.liquid", `---
hi: value
argData:
  hi: liquidHi
  bye: liquidBye
---
{% renderTemplate "11ty.js" argData %}
module.exports = "TESTING";
{% endrenderTemplate %}
`);
  t.assert.strictEqual(html, `TESTING`);
});

test("Use nunjucks in liquid", async (t) => {
  let html = await getTestOutputForTemplate("nunjucks.liquid", `---
hi: value
argData:
  hi: liquidHi
  bye: liquidBye
---
{% renderTemplate "njk" argData %}
{% set bye = "abldskjfl" %}
* {{ hi | reverse }}
* {{ bye | reverse }}
{% endrenderTemplate %}
`);
  t.assert.strictEqual(
    html,
    `* iHdiuqil
* lfjksdlba`
  );
});

test("Use markdown in liquid", async (t) => {
  let html = await getTestOutputForTemplate("md.liquid", `---
hi: value
argData:
  hi: liquidHi
  bye: liquidBye
---
{% renderTemplate "md" argData %}
# Hello {{ hi }}
* Testing
{% endrenderTemplate %}`);
  t.assert.strictEqual(
    html,
    `<h1>Hello {{ hi }}</h1>
<ul>
<li>Testing</li>
</ul>`
  );
});

test("Use nunjucks file in njk (uses renderTemplate inside of the nunjucks file)", async (t) => {
  let html = await getTestOutputForFile("./test/stubs-render-plugin/njk-file.njk");
  t.assert.strictEqual(
    html,
    `TESTING

TESTING IN LIQUID

* 999`
  );
});

test("Use 11ty.js file in njk", async (t) => {
  let html = await getTestOutputForFile("./test/stubs-render-plugin/11tyjs-file.njk");
  t.assert.strictEqual(html, `TESTING`);
});

// 3.0 breaking change, we can’t alias to 11ty.js any more
test.skip("Breaking Change (3.0): Use txt file in njk (override to 11ty.js)", async (t) => {
  let html = await getTestOutputForFile("./test/stubs-render-plugin/11tyjs-file-override.njk");
  t.assert.strictEqual(html, `TESTING`);
});

test("Use nunjucks file in liquid but it doesn’t exist", async (t) => {
  await t.assert.rejects(async () => {
    await getTestOutputForFile("./test/stubs-render-plugin/njk-file-not-exist.liquid");
  });
});

test("No syntax passed, uses parent page syntax: liquid", async (t) => {
  let html = await getTestOutputForTemplate("false.liquid", `{% renderTemplate %}
{% assign name = "Bruno" %}
# Hello {{ name }}
* Testing
{% endrenderTemplate %}
`);
  t.assert.strictEqual(
    html,
    `# Hello Bruno
* Testing`
  );
});

test("No syntax passed (uses parent page syntax), but does pass data: liquid", async (t) => {
  let html = await getTestOutputForTemplate("data-no-templatelang.liquid", `---
argData:
  name: Bruno
---
{% renderTemplate argData %}
# Hello {{ name }}
* Testing
{% endrenderTemplate %}
`);
  t.assert.strictEqual(
    html,
    `# Hello Bruno
* Testing`
  );
});

test("#4451 renderFile but the target has front matter.", async (t) => {
  let html = await getTestOutputForFile("./test/stubs-render-plugin/using-frontmatter.liquid");
  t.assert.strictEqual(html, `frontmatterString`);
});

test("#4451 renderFile front matter is overridden by passed data", async (t) => {
  let html = await getTestOutputForTemplate(
    "frontmatter-override.njk",
    `{% renderFile "./test/stubs-render-plugin/_includes/frontmatter.liquid", { test: "passed" } %}`,
  );
  t.assert.strictEqual(html, `passed`);
});

test("#4451 renderFile front matter overrides global data (accessGlobalData)", async (t) => {
  let html = await getTestOutputForFile("./test/stubs-virtual-nowrite/", ($config) => {
    $config.addPlugin(RenderPlugin, { accessGlobalData: true });
    $config.addGlobalData("test", "global");
    $config.addTemplate(
      "frontmatter-global.njk",
      `{% renderFile "./test/stubs-render-plugin/_includes/frontmatter.liquid" %}`,
    );
  });
  t.assert.strictEqual(html, `frontmatterString`);
});

test("#4451 Direct use of render file plugin with front matter", async (t) => {
  let fn = await RenderPluginFile("./test/stubs-render-plugin/_includes/frontmatter.liquid");
  t.assert.strictEqual((await fn()).trim(), `frontmatterString`);
  t.assert.strictEqual((await fn({ test: "passed" })).trim(), `passed`);
});

// Idea from https://twitter.com/raymondcamden/status/1460961620247650312
test("Capture nunjucks render output to a liquid variable", async (t) => {
  let html = await getTestOutputForTemplate("capture-njk.liquid", `---
argData:
  num: 2
---
{% capture nunjucksOutput %}
{% renderTemplate "njk", argData %}
{% set njkVar = num * 2 %}
{{ njkVar }}
{% endrenderTemplate %}
{% endcapture %}
{{ nunjucksOutput }}`);
  t.assert.strictEqual(html, `4`);
});

// Idea from https://twitter.com/raymondcamden/status/1460961620247650312
// Possibly blocked by async in {% set %} https://github.com/mozilla/nunjucks/issues/815
test("Capture liquid render output to a njk variable", async (t) => {
  let html = await getTestOutputForTemplate("capture-liquid.njk", `---
argData:
  num: 2
---
{% setAsync "liquidOutput" %}
{% renderTemplate "liquid", argData %}
{% assign liquidVar = num | times: 2 %}
{{ liquidVar }}
{% endrenderTemplate %}
{% endsetAsync %}
{{ liquidOutput }}`);
  t.assert.strictEqual(html, `4`);
});

test("Capture liquid render output to a njk variable (new async support for set)", async (t) => {
  let html = await getTestOutputForTemplate("capture-liquid-set.njk", `---
argData:
  num: 2
---
{% set liquidOutput %}
{% renderTemplate "liquid", argData %}
{% assign liquidVar = num | times: 2 %}
{{ liquidVar }}
{% endrenderTemplate %}
{% endset %}
{{ liquidOutput }}`);
  t.assert.strictEqual(html, `4`);
});

test("Remap non-object data to data._ if object is not passed in", async (t) => {
  let html = await getTestOutputForTemplate("bad-data.njk", `{% renderTemplate "liquid", "string" %}
{{ _ }}
{% endrenderTemplate %}
`);
  t.assert.strictEqual(html, "string");
});

test("Direct use of render string plugin, rendering Nunjucks (and nested Liquid)", async (t) => {
  let renderMgr = new RenderManager();
  renderMgr.config(function ($config) {
    $config.addFilter("testing", function () {
      return "tested.";
    });
  });
  let fn = await renderMgr.compile(
    `{%- set nunjucksVar = 69 -%}
{{ hi }}
{{ nunjucksVar }}
{{ "who" | testing }}
{% renderTemplate "liquid", argData %}
{% assign liquidVar = 138 %}
* {{ hi }} test test {{ bye }} {{ liquidVar }}
{% endrenderTemplate %}
`,
    "njk"
  );

  let data = {
    hi: "nunjucksHi",
    argData: {
      hi: "liquidHi",
      bye: "liquidBye",
    },
  };
  let html = await fn(data);

  t.assert.strictEqual(
    normalizeNewLines(html.trim()),
    `nunjucksHi
69
tested.


* liquidHi test test liquidBye 138`
  );
});

test("Direct use of render string plugin, rendering Liquid (and nested Nunjucks)", async (t) => {
  let renderMgr = new RenderManager();
  renderMgr.config(function ($config) {
    $config.addFilter("testing", function () {
      return "tested.";
    });
  });

  let fn = await renderMgr.compile(
    `{%- assign liquidVar = 69 -%}
{{ hi }}
{{ liquidVar }}
{{ "who" | testing }}
{% renderTemplate "njk", argData %}
{% set njkVar = 138 %}
* {{ hi }} test test {{ bye }} {{ njkVar }}
{% endrenderTemplate %}
`,
    "liquid"
  );
  let data = {
    hi: "liquidHi",
    argData: {
      hi: "njkHi",
      bye: "njkBye",
    },
  };
  let html = await fn(data);

  t.assert.strictEqual(
    normalizeNewLines(html.trim()),
    `liquidHi
69
tested.


* njkHi test test njkBye 138`
  );
});

test("Direct use of render file plugin, rendering Nunjucks (and nested Liquid)", async (t) => {
  let fn = await RenderPluginFile("./test/stubs-render-plugin/liquid-direct.njk", {
    config: function ($config) {
      $config.addPlugin(RenderPlugin);
      $config.addFilter("testing", function () {
        return "tested.";
      });
    },
  });
  let data = {
    hi: "liquidHi",
    argData: {
      hi: "njkHi",
      bye: "njkBye",
    },
  };
  let html = await fn(data);

  t.assert.strictEqual(
    normalizeNewLines(html.trim()),
    `liquidHi
69
tested.


* njkHi test test njkBye 138`
  );
});

test("Use page in renderTemplate (liquid in liquid)", async (t) => {
  let html = await getTestOutputForTemplate("liquid-page.liquid", `{% renderTemplate "liquid" %}
{{ page.url }}
{% endrenderTemplate %}
`);
  t.assert.strictEqual(html, `/liquid-page/`);
});

test("Use page in renderTemplate (liquid in njk)", async (t) => {
  let html = await getTestOutputForTemplate("liquid-page.njk", `{% renderTemplate "liquid" %}
{{ page.url }}
{% endrenderTemplate %}
`);
  t.assert.strictEqual(html, `/liquid-page/`);
});

test("Use page in renderTemplate (njk in liquid)", async (t) => {
  let html = await getTestOutputForTemplate("njk-page.liquid", `{% renderTemplate "njk" %}
{{ page.url }}
{% endrenderTemplate %}
`);
  t.assert.strictEqual(html, `/njk-page/`);
});

test("Use eleventy in renderTemplate (njk in liquid)", async (t) => {
  let html = await getTestOutputForTemplate("njk-eleventy.liquid", `---
---
{% renderTemplate "njk" %}
{{ eleventy.version }}
{% endrenderTemplate %}
`);
  t.assert.strictEqual(html.startsWith("4."), true);
});

test("Use eleventy in renderTemplate (liquid in njk)", async (t) => {
  let html = await getTestOutputForTemplate("liquid-eleventy.njk", `---
---
{% renderTemplate "liquid" %}
{{ eleventy.version }}
{% endrenderTemplate %}
`);
  t.assert.strictEqual(html.startsWith("4."), true);
});
test.skip("Use nunjucks in liquid (access to all global data)", async (t) => {
  let html = await getTestOutputForTemplate("nunjucks-global.liquid", `---
hi: globalHi
---
{% renderTemplate "njk" %}
{{ hi }}
{% endrenderTemplate %}
`);
  t.assert.strictEqual(html, `globalHi`);
});

test.skip("Use liquid in njk (access to all global data)", async (t) => {
  let html = await getTestOutputForTemplate("liquid-global.njk", `---
hi: globalHi
---
{% renderTemplate "liquid" %}
{{ hi }}123
{% endrenderTemplate %}
`);
  t.assert.strictEqual(html, `globalHi`);
});

test("renderContent filter #3369 #3370 via renderTemplate (njk)", async (t) => {
  let html = await getTestOutputForTemplate("nunjucks-frontmatter.njk", `---
hi: "{% test %}"
---
{{ hi | renderContent("njk") }}
{# {% renderTemplate "njk", hi %}{{ _ }}{% endrenderTemplate %} #}
`, ($config) => {
    $config.addShortcode("test", () => "test content")
  });
  t.assert.strictEqual(html, "test content");
});

test("#3368 #3810 config init bug with RenderManager", async (t) => {
  let elev = new Eleventy("./test/stubs-3810/", false, {
    configPath: "./test/stubs-3810/eleventy.config.js",
  });
  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, `<h1>Sign up for our newsletter!</h1>`);
});

async function getCustomExtensionOutput(renderFn) {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: ($config) => {
      $config.addPlugin(RenderPlugin);
      $config.addExtension("custom", {
        compile() {
          return (data) => renderFn($config.javascript.functions.renderTemplate, data);
        },
      });
      $config.addTemplateFormats("custom");
      $config.addTemplate("index.custom", "");
    },
  });

  let results = await elev.toJSON();
  return results[0].content;
}

test("#2912 renderTemplate called without a `this` context", async (t) => {
  let html = await getCustomExtensionOutput((renderTemplate, data) => {
    return renderTemplate("{{ page.url }}", "njk", { page: data.page });
  });
  t.assert.strictEqual(html, "/");
});

test("#2912 renderTemplate data `page` takes precedence over `this.page`", async (t) => {
  let html = await getCustomExtensionOutput((renderTemplate) => {
    return renderTemplate.call({ page: { url: "/context/" } }, "{{ page.url }}", "njk", { page: { url: "/data/" } });
  });
  t.assert.strictEqual(html, "/data/");
});

async function getCompileCount(pluginOptions, templates) {
  let counter = { compiles: 0 };
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.addPlugin(RenderPlugin, pluginOptions);
      $config.addExtension("cnt", {
        compile: (str) => {
          counter.compiles++;
          return (data) => `${str.trim()} ${data.name}`;
        },
      });
      for (let [name, content] of Object.entries(templates)) {
        $config.addTemplate(name, content);
      }
    },
  });

  let results = await elev.toJSON();
  let content = results.map((entry) => entry.content).sort();
  return { compileCount: counter.compiles, counter, content, elev };
}

const renderFileTemplates = {
  "a.njk": `{% renderFile "./test/stubs-render-plugin/_includes/cached.cnt", { name: "A" } %}`,
  "b.njk": `{% renderFile "./test/stubs-render-plugin/_includes/cached.cnt", { name: "B" } %}`,
};

const renderTemplateTemplates = {
  "a.njk": `{% renderTemplate "cnt", { name: "A" } %}Hello{% endrenderTemplate %}`,
  "b.njk": `{% renderTemplate "cnt", { name: "B" } %}Hello{% endrenderTemplate %}`,
};

test("renderFile compiles once per page by default", async (t) => {
  let { compileCount, content } = await getCompileCount(undefined, renderFileTemplates);
  t.assert.deepStrictEqual(content, ["Hello A", "Hello B"]);
  t.assert.strictEqual(compileCount, 2);
});

test("renderFile with memoize: 'file' compiles once", async (t) => {
  let { compileCount, content } = await getCompileCount({ memoize: "file" }, renderFileTemplates);
  t.assert.deepStrictEqual(content, ["Hello A", "Hello B"]);
  t.assert.strictEqual(compileCount, 1);
});

test("renderTemplate compiles once per page by default", async (t) => {
  let { compileCount, content } = await getCompileCount(undefined, renderTemplateTemplates);
  t.assert.deepStrictEqual(content, ["Hello A", "Hello B"]);
  t.assert.strictEqual(compileCount, 2);
});

test("renderTemplate with memoize: 'string' compiles once", async (t) => {
  let { compileCount, content } = await getCompileCount({ memoize: "string" }, renderTemplateTemplates);
  t.assert.deepStrictEqual(content, ["Hello A", "Hello B"]);
  t.assert.strictEqual(compileCount, 1);
});

test("renderFile with memoize: 'file' clears on resource modified", async (t) => {
  let { counter, elev } = await getCompileCount({ memoize: "file" }, renderFileTemplates);
  t.assert.strictEqual(counter.compiles, 1);

  elev.eleventyConfig.eventBus.emit("buildawesome.resourcemodified", "./test/stubs-render-plugin/_includes/cached.cnt");
  await elev.toJSON();
  t.assert.strictEqual(counter.compiles, 2);
});

test("memoize: 'file,string' memoizes both", async (t) => {
  let { compileCount, content } = await getCompileCount({ memoize: "file,string" }, {
    ...renderFileTemplates,
    "c.njk": `{% renderTemplate "cnt", { name: "C" } %}Hi{% endrenderTemplate %}`,
    "d.njk": `{% renderTemplate "cnt", { name: "D" } %}Hi{% endrenderTemplate %}`,
  });
  t.assert.deepStrictEqual(content, ["Hello A", "Hello B", "Hi C", "Hi D"]);
  t.assert.strictEqual(compileCount, 2);
});

test("Compiling without an extensionMap reuses engines (no listener per call)", async (t) => {
  let templateConfig = await getTemplateConfigInstance();
  let events = templateConfig.userConfig.events;
  let count = () => events.listenerCount("buildawesome#templatemodified");
  let before = count();

  for (let j = 0; j < 10; j++) {
    let fn = await RenderPluginString.call({}, "{{ x }}", "njk", { templateConfig });
    t.assert.strictEqual(await fn({ x: j }), String(j));
  }

  t.assert.strictEqual(count(), before + 1);

  // A changed file drops the reused engines
  templateConfig.eventBus.emit("buildawesome.resourcemodified", "./test/stubs/index.njk");
  await new Promise((resolve) => setTimeout(resolve, 0));
  t.assert.strictEqual(count(), before);

  let fn = await RenderPluginString.call({}, "{{ x }}", "njk", { templateConfig });
  t.assert.strictEqual(await fn({ x: "ok" }), "ok");
});

test("Nunjucks paired tagName with digits and underscores", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.addPlugin(RenderPlugin, { tagName: "render_2" });
      $config.addTemplate("index.njk", `{% render_2 "liquid" %}{{ "hi" | upcase }}{% endrender_2 %}`);
    },
  });

  let [result] = await elev.toJSON();
  t.assert.strictEqual(result.content.trim(), "HI");
});

test("Invalid tagName throws", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: function ($config) {
      $config.addPlugin(RenderPlugin, { tagName: "render$" });
    },
  });

  await t.assert.rejects(elev.toJSON(), (error) => /Invalid RenderPlugin `tagName` option/.test(error.cause?.message));
});

test("Removed RenderManager methods throw", async (t) => {
  let renderMgr = new RenderManager();
  t.assert.throws(() => renderMgr.initialGlobalData, /was removed in v4/);
  t.assert.throws(() => renderMgr.getData(), /was removed in v4/);
  t.assert.throws(() => renderMgr.render(), /was removed in v4/);
});
