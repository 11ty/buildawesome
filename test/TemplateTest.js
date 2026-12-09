import test from "node:test";
import fs from "fs";
import { format } from "prettier";
import TOML from "@iarna/toml";
import * as yaml from "js-yaml";

import TemplateData from "../src/Data/TemplateData.js";
import FileSystemSearch from "../src/FileSystemSearch.js";
import ExtensionMap from "../src/ExtensionMap.js";
import ErrorUtil from "../src/Errors/ErrorUtil.js";
import TemplateContentPrematureUseError from "../src/Errors/TemplateContentPrematureUseError.js";
import { isTypeScriptSupported } from "../src/Util/TypeScriptFeatureTest.cjs";

import { normalizeNewLines } from "./Util/normalizeNewLines.js";
import getNewTemplate from "./_getNewTemplateForTests.js";
import { getRenderedTemplates as getRenderedTmpls, renderLayout, renderTemplate } from "./_getRenderedTemplates.js";
import { getTemplateConfigInstance, getTemplateConfigInstanceCustomCallback } from "./_testHelpers.js";
import TemplateEngineManager from "../src/Engines/TemplateEngineManager.js";

async function getRenderedData(tmpl, pageNumber = 0) {
  let data = await tmpl.getData();
  let templates = await tmpl.getTemplates(data);
  return templates[pageNumber].data;
}

async function cleanHtml(str) {
  return (await format(str, { parser: "html" })).trim();
}

// Template keys are relative to the input directory.
async function getVirtualConfig(dirs, templates, configCallback) {
  return getTemplateConfigInstanceCustomCallback(dirs, (cfg) => {
    configCallback?.(cfg);
    for (let [inputPath, content] of Object.entries(templates)) {
      cfg.addTemplate(inputPath, content);
    }
  });
}

async function getVirtualTemplate(path, inputDir, outputDir, templates) {
  let eleventyConfig = await getVirtualConfig({ input: inputDir, output: outputDir }, templates);
  return getNewTemplate(path, inputDir, outputDir, null, null, eleventyConfig);
}

async function getVirtualTemplateWithData(path, inputDir, outputDir, templates) {
  let eleventyConfig = await getVirtualConfig({ input: inputDir, output: outputDir }, templates);
  let dataObj = new TemplateData(eleventyConfig);
  dataObj.extensionMap = new ExtensionMap(eleventyConfig);
  dataObj.setProjectUsingEsm(true);
  return getNewTemplate(path, inputDir, outputDir, dataObj, null, eleventyConfig);
}

const TEMPLATE_FRONT_MATTER = `---
key1: value1
key2: value2
key3: value3
---
c:{{ key1 }}:{{ key2 }}:{{ key3 }}`;

const TEMPLATE_WITH_LAYOUT_CONTENT = `---
layout: defaultLayoutLayoutContent
keymain: valuemain
title: 'Font Aliasing, or How to Rename a Font in CSS'
permalink: /rename-font/
---
<p>Hello.</p>
`;

const PREMATURE_TEMPLATES = {
  "test.njk": `{{ sample.templateContent }}`,
  "test.liquid": `{{ collections.all[0].templateContent }}`,
  "test.md": `{{ sample.templateContent }}
`,
  "filter.njk": `{{ samples | renderedContent }}
`,
  "test.wrapped": `sample
`,
  "test.11ty.cjs": function (data) {
    return data.collections.all[0].templateContent;
  },
};

const CUSTOM_FRONT_MATTER_TEMPLATES = {
  "template-excerpt-comment.njk": `---
front: hello
---
This is an excerpt.
<!-- excerpt -->
This is content.`,
  "template-newline1.njk": `---
front: hello
---
This is an excerpt.---
This is content.`,
  "template-newline2.njk": `---
front: hello
---
This is an excerpt.---This is content.`,
  "template-newline3.njk": `---
front: hello
---
This is an excerpt.
---This is content.`,
  "template-toml.njk": `---toml
front = "hello"
---
This is content.`,
  "template.njk": `---
front: hello
---
This is an excerpt.
---
This is content.`,
};

const HTML_TEMPLATE = `<html>
<body>
	This is an html template.
</body>
</html>`;

const LAYOUT_DATA = `---
keylayout: valuelayout
postRank: 4
daysPosted: 152
yearsPosted: 0.4
---

<div id="layout">
  {{ content }}
</div>`;

async function _testCompleteRender(tmpl) {
  let data = await tmpl.getData();
  let entry = await tmpl.getTemplateMapEntry(data);

  entry._pages = await entry.template.getTemplates(entry.data);
  let nestedContent = await Promise.all(
    entry._pages.map(async (page) => {
      page.templateContent = await page.template.renderPageEntryWithoutLayout(page);
      return page.template.renderPageEntry(page);
    })
  );

  let contents = [].concat(...nestedContent);
  return contents;
}

test("getTemplateSubFolder", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/template.liquid", "./test/stubs/", "./dist", { "template.liquid": "" });
  t.assert.strictEqual(tmpl.getTemplateSubfolder(), "");
});

test("getTemplateSubFolder, output is a subdir of input", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/template.liquid",
    "./test/stubs/",
    "./test/stubs/_site",
    { "template.liquid": "" }
  );
  t.assert.strictEqual(tmpl.getTemplateSubfolder(), "");
});

test("output path maps to an html file", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/template.liquid", "./test/stubs/", "./dist", { "template.liquid": "" });
  t.assert.strictEqual(tmpl.inputDir, "./test/stubs/");
  t.assert.strictEqual(tmpl.outputDir, "./dist/");
  t.assert.strictEqual(tmpl.getTemplateSubfolder(), "");

  let data = await tmpl.getData();
  t.assert.strictEqual(await tmpl.getOutputPath(data), "./dist/template/index.html");
});

test("subfolder outputs to a subfolder", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/subfolder/subfolder.liquid",
    "./test/stubs/",
    "./dist",
    { "subfolder/subfolder.liquid": "subfolder" }
  );
  let data = await tmpl.getData();
  t.assert.strictEqual(tmpl.parsed.dir, "./test/stubs/subfolder");
  t.assert.strictEqual(tmpl.getTemplateSubfolder(), "subfolder");
  t.assert.strictEqual(await tmpl.getOutputPath(data), "./dist/subfolder/subfolder/index.html");
});

test("subfolder outputs to double subfolder", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/subfolder/subfolder/subfolder.liquid",
    "./test/stubs/",
    "./dist",
    { "subfolder/subfolder/subfolder.liquid": "" }
  );
  let data = await tmpl.getData();
  t.assert.strictEqual(tmpl.parsed.dir, "./test/stubs/subfolder/subfolder");
  t.assert.strictEqual(tmpl.getTemplateSubfolder(), "subfolder/subfolder");
  t.assert.strictEqual(await tmpl.getOutputPath(data), "./dist/subfolder/subfolder/subfolder/index.html");
});

test("HTML files output to the same as the input directory have a file suffix added (only if index, this is not index).", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/testing.html", "./test/stubs", "./test/stubs", { "testing.html": HTML_TEMPLATE });
  let data = await tmpl.getData();
  t.assert.strictEqual(await tmpl.getOutputPath(data), "./test/stubs/testing/index.html");
});

test("HTML files output to the same as the input directory have a file suffix added (only if index, this _is_ index).", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/index.html", "./test/stubs", "./test/stubs", { "index.html": HTML_TEMPLATE });
  let data = await tmpl.getData();
  t.assert.strictEqual(await tmpl.getOutputPath(data), "./test/stubs/index.html");
});

test("HTML files output to the same as the input directory have a file suffix added (only if index, this _is_ index, subfolder).", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/subfolder/index.html",
    "./test/stubs",
    "./test/stubs",
    { "subfolder/index.html": "" }
  );
  let data = await tmpl.getData();
  t.assert.strictEqual(await tmpl.getOutputPath(data), "./test/stubs/subfolder/index.html");
});

test("Test raw front matter from template (yaml)", async (t) => {
  // https://github.com/jonschlinkert/gray-matter/blob/master/examples/yaml.js
  let tmpl = await getVirtualTemplate(
    "./test/stubs/templateFrontMatter.liquid",
    "./test/stubs/",
    "./dist",
    { "templateFrontMatter.liquid": TEMPLATE_FRONT_MATTER }
  );
  t.assert.ok(await tmpl.getInputContent(), "template exists and can be opened.");

  t.assert.strictEqual((await tmpl._testGetFrontMatter()).data.key1, "value1");
  t.assert.strictEqual((await tmpl._testGetFrontMatter()).data.key3, "value3");

  let data = await tmpl.getData();
  t.assert.strictEqual(data.key1, "value1");
  t.assert.strictEqual(data.key3, "value3");

  let pages = await getRenderedTmpls(tmpl, data);
  t.assert.strictEqual(pages[0].templateContent.trim(), "c:value1:value2:value3");
});

test("Test raw front matter from template (json)", async (t) => {
  // https://github.com/jonschlinkert/gray-matter/blob/master/examples/json.js
  let tmpl = await getVirtualTemplate(
    "./test/stubs/templateFrontMatterJson.liquid",
    "./test/stubs/",
    "./dist",
    { "templateFrontMatterJson.liquid": `---json
{
  "key1": "value1",
  "key2": "value2",
  "key3": "value3"
}
---
c:{{ key1 }}:{{ key2 }}:{{ key3 }}` }
  );

  t.assert.strictEqual((await tmpl._testGetFrontMatter()).data.key1, "value1");
  t.assert.strictEqual((await tmpl._testGetFrontMatter()).data.key3, "value3");

  let data = await tmpl.getData();
  t.assert.strictEqual(data.key1, "value1");
  t.assert.strictEqual(data.key3, "value3");

  let pages = await getRenderedTmpls(tmpl, data);
  t.assert.strictEqual(pages[0].templateContent.trim(), "c:value1:value2:value3");
});

test("Test raw front matter from template (js)", async (t) => {
  // https://github.com/jonschlinkert/gray-matter/blob/master/examples/javascript.js
  let tmpl = await getVirtualTemplate(
    "./test/stubs/templateFrontMatterJs.njk",
    "./test/stubs/",
    "./dist",
    { "templateFrontMatterJs.njk": `---js
{
  key1: "value1",
  key2: function(value) {
    return value.toUpperCase();
  },
  key3: "value3"
}
---
c:{{ key1 }}:{{ key2("value2") }}:{{ key3 }}
` }
  );

  t.assert.strictEqual((await tmpl._testGetFrontMatter()).data.key1, "value1");
  t.assert.strictEqual((await tmpl._testGetFrontMatter()).data.key3, "value3");

  let data = await tmpl.getData();
  t.assert.strictEqual(data.key1, "value1");
  t.assert.strictEqual(data.key3, "value3");

  let pages = await getRenderedTmpls(tmpl, data);
  t.assert.strictEqual(pages[0].templateContent.trim(), "c:value1:VALUE2:value3");
});

test("Test that getData() works", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/templateFrontMatter.liquid",
    "./test/stubs/",
    "./dist",
    { "templateFrontMatter.liquid": TEMPLATE_FRONT_MATTER }
  );
  let data = await tmpl.getData();

  t.assert.strictEqual(data.key1, "value1");
  t.assert.strictEqual(data.key3, "value3");
});

test("One Layout (using new content var)", async (t) => {
  let tmpl = await getVirtualTemplateWithData(
    "./test/stubs/templateWithLayoutKey.liquid",
    "./test/stubs/",
    "dist",
    {
      "templateWithLayoutKey.liquid": `---
layout: defaultLayout
keymain: valuemain
title: 'Font Aliasing, or How to Rename a Font in CSS'
permalink: /rename-font/
---

<p>Hello.</p>`,
      "_includes/defaultLayout.liquid": `${LAYOUT_DATA}
`,
    }
  );

  t.assert.strictEqual((await tmpl._testGetFrontMatter()).data[tmpl.config.keys.layout], "defaultLayout");

  let data = await tmpl.getData();
  t.assert.strictEqual(data[tmpl.config.keys.layout], "defaultLayout");

  t.assert.strictEqual(
    normalizeNewLines(await cleanHtml(await renderLayout(tmpl, data))),
    `<div id="layout">
  <p>Hello.</p>
</div>`
  );

  t.assert.strictEqual(data.keymain, "valuemain");
  t.assert.strictEqual(data.keylayout, "valuelayout");
});

test("One Layout (using content)", async (t) => {
  let tmpl = await getVirtualTemplateWithData(
    "./test/stubs/templateWithLayoutContent.liquid",
    "./test/stubs/",
    "dist",
    {
      "templateWithLayoutContent.liquid": TEMPLATE_WITH_LAYOUT_CONTENT,
      "_includes/defaultLayoutLayoutContent.liquid": LAYOUT_DATA,
    }
  );

  t.assert.strictEqual((await tmpl._testGetFrontMatter()).data[tmpl.config.keys.layout], "defaultLayoutLayoutContent");

  let data = await tmpl.getData();
  t.assert.strictEqual(data[tmpl.config.keys.layout], "defaultLayoutLayoutContent");

  t.assert.strictEqual(
    normalizeNewLines(await cleanHtml(await renderLayout(tmpl, data))),
    `<div id="layout">
  <p>Hello.</p>
</div>`
  );

  t.assert.strictEqual(data.keymain, "valuemain");
  t.assert.strictEqual(data.keylayout, "valuelayout");
});

test("One Layout (layouts disabled)", async (t) => {
  let tmpl = await getVirtualTemplateWithData(
    "./test/stubs/templateWithLayoutContent.liquid",
    "./test/stubs/",
    "dist",
    {
      "templateWithLayoutContent.liquid": TEMPLATE_WITH_LAYOUT_CONTENT,
      "_includes/defaultLayoutLayoutContent.liquid": LAYOUT_DATA,
    }
  );

  t.assert.strictEqual((await tmpl._testGetFrontMatter()).data[tmpl.config.keys.layout], "defaultLayoutLayoutContent");

  let data = await tmpl.getData();
  t.assert.strictEqual(data[tmpl.config.keys.layout], "defaultLayoutLayoutContent");

  t.assert.strictEqual(await cleanHtml(await tmpl.renderPageEntryWithoutLayout({
    rawInput: await tmpl.getPreRender(),
    data: data
  })), "<p>Hello.</p>");

  t.assert.strictEqual(data.keymain, "valuemain");
  t.assert.strictEqual(data.keylayout, "valuelayout");
});

test("One Layout (liquid test)", async (t) => {
  let tmpl = await getVirtualTemplateWithData(
    "./test/stubs/templateWithLayout.liquid",
    "./test/stubs/",
    "dist",
    {
      "templateWithLayout.liquid": `---
layout: layoutLiquid.liquid
keymain: valuemain
title: 'Font Aliasing, or How to Rename a Font in CSS'
permalink: /rename-font/
---

<p>Hello.</p>`,
      "_includes/layoutLiquid.liquid": `---
keylayout: valuelayout
---

<div id="layout">
  {{ content }}
</div>
`,
    }
  );

  t.assert.strictEqual((await tmpl._testGetFrontMatter()).data[tmpl.config.keys.layout], "layoutLiquid.liquid");

  let data = await tmpl.getData();
  t.assert.strictEqual(data[tmpl.config.keys.layout], "layoutLiquid.liquid");

  t.assert.strictEqual(
    normalizeNewLines(await cleanHtml(await renderLayout(tmpl, data))),
    `<div id="layout">
  <p>Hello.</p>
</div>`
  );

  t.assert.strictEqual(data.keymain, "valuemain");
  t.assert.strictEqual(data.keylayout, "valuelayout");
});

test("Two Layouts", async (t) => {
  let tmpl = await getVirtualTemplateWithData(
    "./test/stubs/templateTwoLayouts.liquid",
    "./test/stubs/",
    "dist",
    {
      "templateTwoLayouts.liquid": `---
layout: layout-a
key1: value1
title: 'Font Aliasing, or How to Rename a Font in CSS'
permalink: /rename-font/
postRank: 4
daysPosted: 152
yearsPosted: 0.4
---

<p>{{ upstream }}</p>`,
      "_includes/layout-a.liquid": `---
layout: layout-b
key1: value1-a
upstream: value2-a
---

<div id="layout-a">
  {{ content }}
</div>
`,
      "_includes/layout-b.liquid": `---
key1: value1-b
upstream: value2-b
daysPosted: 154
---

<div id="layout-b">
  {{ content }}
</div>
`,
    }
  );

  t.assert.strictEqual((await tmpl._testGetFrontMatter()).data[tmpl.config.keys.layout], "layout-a");

  let data = await tmpl.getData();
  t.assert.strictEqual(data[tmpl.config.keys.layout], "layout-a");
  t.assert.strictEqual(data.key1, "value1");

  t.assert.strictEqual(
    normalizeNewLines(await cleanHtml(await renderLayout(tmpl, data))),
    `<div id="layout-b">
  <div id="layout-a">
    <p>value2-a</p>
  </div>
</div>`
  );

  t.assert.strictEqual(data.daysPosted, 152);
});

test("Liquid template", async (t) => {
  let tmpl = await getVirtualTemplateWithData(
    "./test/stubs/formatTest.liquid",
    "./test/stubs/",
    "dist",
    {
      "formatTest.liquid": `---
name: zach
---
<p>{{name | capitalize}}</p>`,
    }
  );

  t.assert.strictEqual(await renderTemplate(tmpl, await tmpl.getData()), "<p>Zach</p>");
});

test("Liquid template with include", async (t) => {
  let tmpl = await getNewTemplate("./test/stubs/includer.liquid", "./test/stubs/", "dist");

  t.assert.strictEqual((await renderTemplate(tmpl, await tmpl.getData())).trim(), "<p>This is an include.</p>");
});

test("Permalink output directory", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/permalinked.liquid", "./test/stubs/", "./dist", {
    "permalinked.liquid": `---
permalink: permalinksubfolder/index.html
---
Current url: {{ permalink }}`,
  });
  let data = await tmpl.getData();
  t.assert.strictEqual(await tmpl.getOutputPath(data), "./dist/permalinksubfolder/index.html");
});

test("Permalink output directory from layout", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/permalink-in-layout.liquid",
    "./test/stubs/",
    "./dist",
    {
      "permalink-in-layout.liquid": `---
layout: permalink-in-layout/layout.liquid
---
Current url: {{ permalink }}`,
      "_includes/permalink-in-layout/layout.liquid": `---
permalink: hello/index.html
---
{{ content }}`,
    }
  );
  let data = await tmpl.getData();
  t.assert.strictEqual(await tmpl.getOutputPath(data), "./dist/hello/index.html");
});

test("Permalink output directory from layout (fileslug)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/permalink-in-layout-fileslug.liquid",
    "./test/stubs/",
    "./dist",
    {
      "permalink-in-layout-fileslug.liquid": `---
layout: permalink-in-layout/layout-fileslug.liquid
---
Current url: {{ permalink }}`,
      "_includes/permalink-in-layout/layout-fileslug.liquid": `---
permalink: test/{{ page.fileSlug }}/
---
{{ content }}`,
    }
  );
  let data = await tmpl.getData();
  t.assert.strictEqual(await tmpl.getOutputPath(data), "./dist/test/permalink-in-layout-fileslug/index.html");
});

test("Layout from template-data-file that has a permalink (fileslug) Issue #121", async (t) => {
  let eleventyConfig = await getTemplateConfigInstance({
    dir: {
      input: "test/stubs",
      output: "dist"
    }
  });

  let dataObj = new TemplateData(eleventyConfig);
  dataObj.extensionMap = new ExtensionMap(eleventyConfig);
  dataObj.setProjectUsingEsm(true);
  let tmpl = await getNewTemplate(
    "./test/stubs/permalink-data-layout/test.njk",
    "./test/stubs/",
    "./dist",
    dataObj
  );

  let data = await tmpl.getData();
  let renderedTmpl = (await getRenderedTmpls(tmpl, data))[0];
  t.assert.strictEqual(renderedTmpl.templateContent, "Wrapper:Test 1:test");
  t.assert.strictEqual(await tmpl.getOutputPath(data), "./dist/test/index.html");
});

test("Fileslug in an 11ty.js template Issue #588", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/fileslug.11ty.cjs", "./test/stubs/", "./dist", {
    "fileslug.11ty.cjs": function (data) {
      return `<p>${data.page.fileSlug}</p>`;
    },
  });

  let data = await tmpl.getData();
  let renderedTmpl = (await getRenderedTmpls(tmpl, data))[0];
  t.assert.strictEqual(renderedTmpl.templateContent, "<p>fileslug</p>");
});

test("Local template data file import (without a global data json)", async (t) => {
  let eleventyConfig = await getTemplateConfigInstance({
    dir: {
      input: "test/stubs",
      output: "dist"
    }
  });

  let dataObj = new TemplateData(eleventyConfig);
  dataObj.extensionMap = new ExtensionMap(eleventyConfig);
  dataObj.setProjectUsingEsm(true);
  dataObj.setFileSystemSearch(new FileSystemSearch());
  await dataObj.getGlobalData();

  let tmpl = await getNewTemplate(
    "./test/stubs/component/component.njk",
    "./test/stubs/",
    "./dist",
    dataObj
  );

  let data = await tmpl.getData();
  t.assert.deepStrictEqual(await dataObj.getLocalDataPaths(tmpl.getInputPath()), [
    "./test/stubs/stubs.json",

    "./test/stubs/stubs.11tydata.json",
    "./test/stubs/stubs.11tydata.mjs",
    "./test/stubs/stubs.11tydata.cjs",
    "./test/stubs/stubs.11tydata.js",
    "./test/stubs/stubs.11tydata.mts",
    "./test/stubs/stubs.11tydata.cts",
    "./test/stubs/stubs.11tydata.ts",

    "./test/stubs/stubs.data.json",
    "./test/stubs/stubs.data.mjs",
    "./test/stubs/stubs.data.cjs",
    "./test/stubs/stubs.data.js",
    "./test/stubs/stubs.data.mts",
    "./test/stubs/stubs.data.cts",
    "./test/stubs/stubs.data.ts",

    "./test/stubs/component/component.json",

    "./test/stubs/component/component.11tydata.json",
    "./test/stubs/component/component.11tydata.mjs",
    "./test/stubs/component/component.11tydata.cjs",
    "./test/stubs/component/component.11tydata.js",
    "./test/stubs/component/component.11tydata.mts",
    "./test/stubs/component/component.11tydata.cts",
    "./test/stubs/component/component.11tydata.ts",

    "./test/stubs/component/component.data.json",
    "./test/stubs/component/component.data.mjs",
    "./test/stubs/component/component.data.cjs",
    "./test/stubs/component/component.data.js",
    "./test/stubs/component/component.data.mts",
    "./test/stubs/component/component.data.cts",
    "./test/stubs/component/component.data.ts",
  ]);
  t.assert.strictEqual(data.localdatakey1, "localdatavalue1");
  t.assert.strictEqual(await renderTemplate(tmpl, data), "localdatavalue1");
});

test("Local template data file import (two subdirectories deep)", async (t) => {
  let eleventyConfig = await getTemplateConfigInstance({
    dir: {
      input: "test/stubs",
      output: "dist"
    }
  });

  let dataObj = new TemplateData(eleventyConfig);
  dataObj.extensionMap = new ExtensionMap(eleventyConfig);
  dataObj.setProjectUsingEsm(true);
  dataObj.setFileSystemSearch(new FileSystemSearch());
  await dataObj.getGlobalData();

  let tmpl = await getNewTemplate(
    "./test/stubs/firstdir/seconddir/component.njk",
    "./test/stubs/",
    "./dist",
    dataObj
  );

  t.assert.deepStrictEqual(await dataObj.getLocalDataPaths(tmpl.getInputPath()), [
    "./test/stubs/stubs.json",

    "./test/stubs/stubs.11tydata.json",
    "./test/stubs/stubs.11tydata.mjs",
    "./test/stubs/stubs.11tydata.cjs",
    "./test/stubs/stubs.11tydata.js",
    "./test/stubs/stubs.11tydata.mts",
    "./test/stubs/stubs.11tydata.cts",
    "./test/stubs/stubs.11tydata.ts",

    "./test/stubs/stubs.data.json",
    "./test/stubs/stubs.data.mjs",
    "./test/stubs/stubs.data.cjs",
    "./test/stubs/stubs.data.js",
    "./test/stubs/stubs.data.mts",
    "./test/stubs/stubs.data.cts",
    "./test/stubs/stubs.data.ts",

    "./test/stubs/firstdir/firstdir.json",

    "./test/stubs/firstdir/firstdir.11tydata.json",
    "./test/stubs/firstdir/firstdir.11tydata.mjs",
    "./test/stubs/firstdir/firstdir.11tydata.cjs",
    "./test/stubs/firstdir/firstdir.11tydata.js",
    "./test/stubs/firstdir/firstdir.11tydata.mts",
    "./test/stubs/firstdir/firstdir.11tydata.cts",
    "./test/stubs/firstdir/firstdir.11tydata.ts",

    "./test/stubs/firstdir/firstdir.data.json",
    "./test/stubs/firstdir/firstdir.data.mjs",
    "./test/stubs/firstdir/firstdir.data.cjs",
    "./test/stubs/firstdir/firstdir.data.js",
    "./test/stubs/firstdir/firstdir.data.mts",
    "./test/stubs/firstdir/firstdir.data.cts",
    "./test/stubs/firstdir/firstdir.data.ts",

    "./test/stubs/firstdir/seconddir/seconddir.json",

    "./test/stubs/firstdir/seconddir/seconddir.11tydata.json",
    "./test/stubs/firstdir/seconddir/seconddir.11tydata.mjs",
    "./test/stubs/firstdir/seconddir/seconddir.11tydata.cjs",
    "./test/stubs/firstdir/seconddir/seconddir.11tydata.js",
    "./test/stubs/firstdir/seconddir/seconddir.11tydata.mts",
    "./test/stubs/firstdir/seconddir/seconddir.11tydata.cts",
    "./test/stubs/firstdir/seconddir/seconddir.11tydata.ts",

    "./test/stubs/firstdir/seconddir/seconddir.data.json",
    "./test/stubs/firstdir/seconddir/seconddir.data.mjs",
    "./test/stubs/firstdir/seconddir/seconddir.data.cjs",
    "./test/stubs/firstdir/seconddir/seconddir.data.js",
    "./test/stubs/firstdir/seconddir/seconddir.data.mts",
    "./test/stubs/firstdir/seconddir/seconddir.data.cts",
    "./test/stubs/firstdir/seconddir/seconddir.data.ts",

    "./test/stubs/firstdir/seconddir/component.json",

    "./test/stubs/firstdir/seconddir/component.11tydata.json",
    "./test/stubs/firstdir/seconddir/component.11tydata.mjs",
    "./test/stubs/firstdir/seconddir/component.11tydata.cjs",
    "./test/stubs/firstdir/seconddir/component.11tydata.js",
    "./test/stubs/firstdir/seconddir/component.11tydata.mts",
    "./test/stubs/firstdir/seconddir/component.11tydata.cts",
    "./test/stubs/firstdir/seconddir/component.11tydata.ts",

    "./test/stubs/firstdir/seconddir/component.data.json",
    "./test/stubs/firstdir/seconddir/component.data.mjs",
    "./test/stubs/firstdir/seconddir/component.data.cjs",
    "./test/stubs/firstdir/seconddir/component.data.js",
    "./test/stubs/firstdir/seconddir/component.data.mts",
    "./test/stubs/firstdir/seconddir/component.data.cts",
    "./test/stubs/firstdir/seconddir/component.data.ts",
  ]);
});

test("Posts inherits local JSON, layouts", async (t) => {
  let eleventyConfig = await getTemplateConfigInstance({
    dir: {
      input: "test/stubs",
      output: "dist"
    }
  });

  let dataObj = new TemplateData(eleventyConfig);
  dataObj.extensionMap = new ExtensionMap(eleventyConfig);
  dataObj.setProjectUsingEsm(true);
  dataObj.setFileSystemSearch(new FileSystemSearch());
  await dataObj.getGlobalData();

  let tmpl = await getNewTemplate(
    "./test/stubs/posts/post1.njk",
    "./test/stubs/",
    "./dist",
    dataObj
  );

  let localDataPaths = await dataObj.getLocalDataPaths(tmpl.getInputPath());
  t.assert.deepStrictEqual(localDataPaths, [
    "./test/stubs/stubs.json",

    "./test/stubs/stubs.11tydata.json",
    "./test/stubs/stubs.11tydata.mjs",
    "./test/stubs/stubs.11tydata.cjs",
    "./test/stubs/stubs.11tydata.js",
    "./test/stubs/stubs.11tydata.mts",
    "./test/stubs/stubs.11tydata.cts",
    "./test/stubs/stubs.11tydata.ts",

    "./test/stubs/stubs.data.json",
    "./test/stubs/stubs.data.mjs",
    "./test/stubs/stubs.data.cjs",
    "./test/stubs/stubs.data.js",
    "./test/stubs/stubs.data.mts",
    "./test/stubs/stubs.data.cts",
    "./test/stubs/stubs.data.ts",

    "./test/stubs/posts/posts.json",

    "./test/stubs/posts/posts.11tydata.json",
    "./test/stubs/posts/posts.11tydata.mjs",
    "./test/stubs/posts/posts.11tydata.cjs",
    "./test/stubs/posts/posts.11tydata.js",
    "./test/stubs/posts/posts.11tydata.mts",
    "./test/stubs/posts/posts.11tydata.cts",
    "./test/stubs/posts/posts.11tydata.ts",

    "./test/stubs/posts/posts.data.json",
    "./test/stubs/posts/posts.data.mjs",
    "./test/stubs/posts/posts.data.cjs",
    "./test/stubs/posts/posts.data.js",
    "./test/stubs/posts/posts.data.mts",
    "./test/stubs/posts/posts.data.cts",
    "./test/stubs/posts/posts.data.ts",

    "./test/stubs/posts/post1.json",

    "./test/stubs/posts/post1.11tydata.json",
    "./test/stubs/posts/post1.11tydata.mjs",
    "./test/stubs/posts/post1.11tydata.cjs",
    "./test/stubs/posts/post1.11tydata.js",
    "./test/stubs/posts/post1.11tydata.mts",
    "./test/stubs/posts/post1.11tydata.cts",
    "./test/stubs/posts/post1.11tydata.ts",

    "./test/stubs/posts/post1.data.json",
    "./test/stubs/posts/post1.data.mjs",
    "./test/stubs/posts/post1.data.cjs",
    "./test/stubs/posts/post1.data.js",
    "./test/stubs/posts/post1.data.mts",
    "./test/stubs/posts/post1.data.cts",
    "./test/stubs/posts/post1.data.ts",
  ]);

  let localData = await dataObj.getTemplateDirectoryData(tmpl.getInputPath());
  t.assert.strictEqual(localData.layout, "mylocallayout.njk");

  let globalData = await dataObj.getGlobalData();
  t.assert.ok(globalData.pkg);

  let data = await tmpl.getData();
  t.assert.strictEqual(localData.layout, "mylocallayout.njk");

  t.assert.strictEqual(
    normalizeNewLines((await renderTemplate(tmpl, data)).trim()),
    `<div id="locallayout">Post1
</div>`
  );
});

test("Template and folder name are the same, make sure data imports work ok", async (t) => {
  let eleventyConfig = await getTemplateConfigInstance({
    dir: {
      input: "test/stubs",
      output: "dist"
    }
  });

  let dataObj = new TemplateData(eleventyConfig);
  dataObj.extensionMap = new ExtensionMap(eleventyConfig);
  dataObj.setProjectUsingEsm(true);
  dataObj.setFileSystemSearch(new FileSystemSearch());
  await dataObj.getGlobalData();

  let tmpl = await getNewTemplate(
    "./test/stubs/posts/posts.njk",
    "./test/stubs/",
    "./dist",
    dataObj
  );

  let localDataPaths = await dataObj.getLocalDataPaths(tmpl.getInputPath());
  t.assert.deepStrictEqual(localDataPaths, [
    "./test/stubs/stubs.json",

    "./test/stubs/stubs.11tydata.json",
    "./test/stubs/stubs.11tydata.mjs",
    "./test/stubs/stubs.11tydata.cjs",
    "./test/stubs/stubs.11tydata.js",
    "./test/stubs/stubs.11tydata.mts",
    "./test/stubs/stubs.11tydata.cts",
    "./test/stubs/stubs.11tydata.ts",

    "./test/stubs/stubs.data.json",
    "./test/stubs/stubs.data.mjs",
    "./test/stubs/stubs.data.cjs",
    "./test/stubs/stubs.data.js",
    "./test/stubs/stubs.data.mts",
    "./test/stubs/stubs.data.cts",
    "./test/stubs/stubs.data.ts",

    "./test/stubs/posts/posts.json",

    "./test/stubs/posts/posts.11tydata.json",
    "./test/stubs/posts/posts.11tydata.mjs",
    "./test/stubs/posts/posts.11tydata.cjs",
    "./test/stubs/posts/posts.11tydata.js",
    "./test/stubs/posts/posts.11tydata.mts",
    "./test/stubs/posts/posts.11tydata.cts",
    "./test/stubs/posts/posts.11tydata.ts",

    "./test/stubs/posts/posts.data.json",
    "./test/stubs/posts/posts.data.mjs",
    "./test/stubs/posts/posts.data.cjs",
    "./test/stubs/posts/posts.data.js",
    "./test/stubs/posts/posts.data.mts",
    "./test/stubs/posts/posts.data.cts",
    "./test/stubs/posts/posts.data.ts",
  ]);

  let localData = await dataObj.getTemplateDirectoryData(tmpl.getInputPath());
  t.assert.strictEqual(localData.layout, "mylocallayout.njk");

  let globalData = await dataObj.getGlobalData();
  t.assert.ok(globalData.pkg);

  let data = await tmpl.getData();
  t.assert.strictEqual(localData.layout, "mylocallayout.njk");

  t.assert.strictEqual(
    normalizeNewLines((await renderTemplate(tmpl, data)).trim()),
    `<div id="locallayout">Posts
</div>`
  );
});

test("Clone the template", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/default.liquid", "./test/stubs/", "./dist", { "default.liquid": `{{ "hi" }}` });

  let data = await tmpl.getData();

  let cloned = await tmpl.clone();
  let clonedData = await cloned.getData();

  t.assert.strictEqual(await tmpl.getOutputPath(data), "./dist/default/index.html");
  t.assert.strictEqual(await cloned.getOutputPath(clonedData), "./dist/default/index.html");
  t.assert.strictEqual(cloned.extensionMap, tmpl.extensionMap);
  t.assert.strictEqual(cloned.templateRender, tmpl.templateRender);
});

test("getRenderedData() has all the page variables", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/template.liquid", "./test/stubs/", "./dist", { "template.liquid": "" });
  let data = await getRenderedData(tmpl);

  t.assert.ok(data.page.url);
  t.assert.strictEqual(data.page.url, "/template/");
  t.assert.strictEqual(data.page.fileSlug, "template");
  t.assert.strictEqual(data.page.filePathStem, "/template");
  t.assert.strictEqual(data.page.relativeInputPath, "template.liquid");
  t.assert.ok(data.page.date.getTime());
  t.assert.strictEqual(data.page.inputPath, "./test/stubs/template.liquid");
  t.assert.strictEqual(data.page.outputPath, "./dist/template/index.html");
});

test("Issue #603: page.date Liquid", async (t) => {
  let tmpl = await getNewTemplate("./test/stubs/pagedate.liquid", "./test/stubs/", "./dist");
  let data = await tmpl.getData();

  t.assert.ok(data.page.date);
  t.assert.ok(data.page.date.toUTCString());

  let pages = await getRenderedTmpls(tmpl, data);
  t.assert.strictEqual(pages[0].templateContent.trim(), data.page.date.toString());
});

test("Issue #603: page.date Nunjucks", async (t) => {
  let tmpl = await getNewTemplate("./test/stubs/pagedate.njk", "./test/stubs/", "./dist");
  let data = await tmpl.getData();

  t.assert.ok(data.page.date);
  t.assert.ok(data.page.date.toUTCString());

  let pages = await getRenderedTmpls(tmpl, data);
  t.assert.strictEqual(pages[0].templateContent.trim(), data.page.date.toString());
});

test("Issue #603: page.date.toUTCString() Nunjucks", async (t) => {
  // Note this is not supported in Liquid
  let tmpl = await getNewTemplate("./test/stubs/pagedateutc.njk", "./test/stubs/", "./dist");
  let data = await tmpl.getData();

  t.assert.ok(data.page.date);
  t.assert.ok(data.page.date.toUTCString());

  let pages = await getRenderedTmpls(tmpl, data);
  t.assert.strictEqual(pages[0].templateContent.trim(), data.page.date.toUTCString());
});

test("getTemplates() data has all the root variables", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/template.liquid", "./test/stubs/", "./dist", { "template.liquid": "" });
  let data = await tmpl.getData();
  let templates = await tmpl.getTemplates(data);

  t.assert.strictEqual(templates[0].url, "/template/");
  t.assert.strictEqual(templates[0].fileSlug, "template");
  t.assert.strictEqual(templates[0].filePathStem, "/template");
  t.assert.ok(templates[0].date.getTime());
  t.assert.strictEqual(templates[0].inputPath, "./test/stubs/template.liquid");
  t.assert.strictEqual(templates[0].outputPath, "./dist/template/index.html");
});

test("getTemplates() data has all the page variables", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/template.liquid", "./test/stubs/", "./dist", { "template.liquid": "" });
  let data = await tmpl.getData();
  let templates = await tmpl.getTemplates(data);

  t.assert.strictEqual(templates[0].data.page.url, "/template/");
  t.assert.strictEqual(templates[0].data.page.fileSlug, "template");
  t.assert.strictEqual(templates[0].filePathStem, "/template");
  t.assert.ok(templates[0].data.page.date.getTime());
  t.assert.strictEqual(templates[0].data.page.inputPath, "./test/stubs/template.liquid");
  t.assert.strictEqual(templates[0].data.page.outputPath, "./dist/template/index.html");
});

// Warning `getRenderedTemplates()` is a test function now, so this might be a test testing the tests
test("getRenderedTemplates() data has all the page variables", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/template.liquid", "./test/stubs/", "./dist", { "template.liquid": "" });
  let data = await tmpl.getData();

  let templates = await getRenderedTmpls(tmpl, data);
  t.assert.strictEqual(templates[0].data.page.url, "/template/");
  t.assert.strictEqual(templates[0].data.page.fileSlug, "template");
  t.assert.strictEqual(templates[0].filePathStem, "/template");
  t.assert.ok(templates[0].data.page.date.getTime());
  t.assert.strictEqual(templates[0].data.page.inputPath, "./test/stubs/template.liquid");
  t.assert.strictEqual(templates[0].data.page.outputPath, "./dist/template/index.html");
});

test("getRenderedData() has good slug (empty, index)", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/index.liquid", "./test/stubs/", "./dist", { "index.liquid": "" });
  let data = await getRenderedData(tmpl);
  t.assert.strictEqual(data.page.fileSlug, "");
  t.assert.strictEqual(data.page.filePathStem, "/index");
});

test("getRenderedData() has good slug", async (t) => {
  let tmpl = await getVirtualTemplate("./test/stubs/includer.liquid", "./test/stubs/", "./dist", {
    "includer.liquid": `<p>{% include 'included' %}</p>
`,
  });
  let data = await getRenderedData(tmpl);
  t.assert.strictEqual(data.page.fileSlug, "includer");
  t.assert.strictEqual(data.page.filePathStem, "/includer");
});

test("Override base templating engine from .liquid to njk", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/test-njk.liquid",
    "./test/stubs/",
    "./dist",
    {
      "overrides/test-njk.liquid": `---
templateEngineOverride: njk
title: My Title
---
{{ title }}
`,
    }
  );

  t.assert.strictEqual((await renderTemplate(tmpl, await tmpl.getData())).trim(), "My Title");
});

test("Override base templating engine from markdown to 11ty.js, then markdown", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/test-override-js-markdown.11ty.cjs",
    "./test/stubs/",
    "./dist",
    {
      "test-override-js-markdown.11ty.cjs": class {
        data() {
          return {
            name: "markdown",
            templateEngineOverride: "11ty.js,md"
          };
        }

        render(data) {
          return `# This is ${data.name}`;
        }
      },
    }
  );

  t.assert.strictEqual((await renderTemplate(tmpl, await tmpl.getData())).trim(), "<h1>This is markdown</h1>");
});

test("Override base templating engine from .liquid to md", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/test-md.liquid",
    "./test/stubs/",
    "./dist",
    {
      "overrides/test-md.liquid": `---
templateEngineOverride: md
---
# My Title
`,
    }
  );

  t.assert.strictEqual((await renderTemplate(tmpl, await tmpl.getData())).trim(), "<h1>My Title</h1>");
});

test("Override base templating engine from .liquid to njk,md", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/test-multiple.md",
    "./test/stubs/",
    "./dist",
    {
      "overrides/test-multiple.md": `---
templateEngineOverride: njk,md
title: My Title
---

# {{ title }}
`,
    }
  );

  t.assert.strictEqual((await renderTemplate(tmpl, await tmpl.getData())).trim(), "<h1>My Title</h1>");
});

test("Override base templating engine from .njk to liquid,md", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/test-multiple2.njk",
    "./test/stubs/",
    "./dist",
    {
      "overrides/test-multiple2.njk": `---
templateEngineOverride: liquid,md
title: My Title
---
# {{ title }}
`,
    }
  );

  t.assert.strictEqual((await renderTemplate(tmpl, await tmpl.getData())).trim(), "<h1>My Title</h1>");
});

test("Override base templating engine from .html to njk", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/test.html",
    "./test/stubs/",
    "./dist",
    {
      "overrides/test.html": `---
templateEngineOverride: njk
title: My Title
---
<h2>{{ title }}</h2>
`,
    }
  );

  t.assert.strictEqual((await renderTemplate(tmpl, await tmpl.getData())).trim(), "<h2>My Title</h2>");
});

test("Override base templating engine from .html to (nothing)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/test-empty.html",
    "./test/stubs/",
    "./dist",
    {
      "overrides/test-empty.html": `---
templateEngineOverride:
title: My Title
---
<h2>{{ title }}</h2>
`,
    }
  );

  t.assert.strictEqual((await renderTemplate(tmpl, await tmpl.getData())).trim(), "<h2>{{ title }}</h2>");
});

test("Override base templating engine should error with bad string", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/test-error.njk",
    "./test/stubs/",
    "./dist",
    {
      "overrides/test-error.njk": `---
templateEngineOverride: liquid,njk
title: My Title
---
# {{ title }}
`,
    }
  );

  await t.assert.rejects(async () => {
    await renderTemplate(tmpl, await tmpl.getData());
  });
});

test("Override base templating engine (bypasses markdown)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/test-bypass.md",
    "./test/stubs/",
    "./dist",
    {
      "overrides/test-bypass.md": `---
templateEngineOverride: njk
title: My Title
---

# {{ title }}
`,
    }
  );

  t.assert.strictEqual((await renderTemplate(tmpl, await tmpl.getData())).trim(), "# My Title");
});

test("Override base templating engine to (nothing)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/test-empty.md",
    "./test/stubs/",
    "./dist",
    {
      "overrides/test-empty.md": `---
templateEngineOverride:
title: My Title
---

# {{ title }}
`,
    }
  );

  // not parsed
  t.assert.strictEqual((await renderTemplate(tmpl, await tmpl.getData())).trim(), "# {{ title }}");
});

test("Override base templating engine from .njk to liquid (with a layout that uses njk)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/layout.njk",
    "./test/stubs/",
    "./dist",
    {
      "overrides/layout.njk": `---
templateEngineOverride: liquid
title: My Title
layout: layouts/engineOverrides.njk
---
<h2>{{ title | size }}</h2>`,
      "_includes/layouts/engineOverrides.njk": `---
layoutkey: layoutvalue
---
<div id="{{layoutkey}}">{{ content | safe }}</div>
`,
    }
  );

  t.assert.strictEqual((await renderTemplate(tmpl, await tmpl.getData())).trim(), `<div id="layoutvalue"><h2>8</h2></div>`);
});

test("Override base templating engine from .njk to nothing (with a layout that uses njk)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/layoutfalse.njk",
    "./test/stubs/",
    "./dist",
    {
      "overrides/layoutfalse.njk": `---
templateEngineOverride: false
title: My Title
layout: layouts/engineOverrides.njk
---
<h2><%= title %></h2>`,
      "_includes/layouts/engineOverrides.njk": `---
layoutkey: layoutvalue
---
<div id="{{layoutkey}}">{{ content | safe }}</div>
`,
    }
  );

  t.assert.strictEqual(
    (await renderTemplate(tmpl, await tmpl.getData())).trim(),
    `<div id="layoutvalue"><h2><%= title %></h2></div>`
  );
});

test("Using a markdown source file (with a layout that uses njk), markdown shouldn’t render in layout file", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/test.md",
    "./test/stubs/",
    "./dist",
    {
      "overrides/test.md": `---
title: My Title
layout: layouts/engineOverridesMd.njk
---

# {{ title }}
`,
      "_includes/layouts/engineOverridesMd.njk": `---
layoutkey: layoutvalue
---
# Layout header

<div id="{{layoutkey}}">{{ content | safe }}</div>`,
    }
  );

  t.assert.strictEqual(
    normalizeNewLines((await renderTemplate(tmpl, await tmpl.getData())).trim()),
    `# Layout header

<div id="layoutvalue"><h1>My Title</h1>
</div>`
  );
});

test("renderDirect on a markdown file, permalink should not render markdown", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/permalink-markdown.md",
    "./test/stubs/",
    "./dist",
    {
      "permalink-markdown.md": `---
title: My Title
permalink: /news/my-test-file/index.html
---

# <%= title %>
`,
    }
  );
  let data = await tmpl.getData();
  t.assert.strictEqual(
    await tmpl.renderDirect("/news/my-test-file/index.html", {}, true),
    "/news/my-test-file/index.html"
  );

  t.assert.strictEqual(await tmpl.getRawOutputPath(data), "/news/my-test-file/index.html");
});

test("renderDirect on a markdown file, permalink should not render markdown (with variable)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/permalink-markdown-var.md",
    "./test/stubs/",
    "./dist",
    {
      "permalink-markdown-var.md": `---
title: My Title
permalink: /news/{{ title | slugify }}/index.html
---

# <%= title %>
`,
    }
  );
  let data = await tmpl.getData();
  t.assert.strictEqual(
    await tmpl.renderDirect("/news/{{ slug }}/index.html", { slug: "my-title" }, true),
    "/news/my-title/index.html"
  );

  t.assert.strictEqual(await tmpl.getRawOutputPath(data), "/news/my-title/index.html");
});

test("renderDirect on a markdown file, permalink should not render markdown (has override)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/permalink-markdown-override.md",
    "./test/stubs/",
    "./dist",
    {
      "permalink-markdown-override.md": `---
title: My Title
permalink: /news/my-test-file/index.html
templateEngineOverride: html,md
---

# <%= title %>
`,
    }
  );
  let data = await tmpl.getData();
  t.assert.strictEqual(
    await tmpl.renderDirect("/news/my-test-file/index.html", {}, true),
    "/news/my-test-file/index.html"
  );

  t.assert.strictEqual(await tmpl.getRawOutputPath(data), "/news/my-test-file/index.html");
});

/* Transforms */
test("Test a transform", async (t) => {
  t.plan(2);

  let tmpl = await getVirtualTemplate(
    "./test/stubs/template.liquid",
    "./test/stubs/",
    "./test/stubs/_site",
    {
      "template.liquid": "",
    }
  );

  tmpl.setTransforms({
    transformName: function (content, outputPath) {
      t.assert.strictEqual(outputPath.endsWith(".html"), true);
      return "OVERRIDE BY A TRANSFORM";
    }
  });

  let renders = await _testCompleteRender(tmpl);
  t.assert.strictEqual(renders[0], "OVERRIDE BY A TRANSFORM");
});

// #789: https://github.com/11ty/eleventy/issues/789
test("Test a transform (does it have this.inputPath?)", async (t) => {
  t.plan(3);

  let tmpl = await getVirtualTemplate(
    "./test/stubs/template.liquid",
    "./test/stubs/",
    "./test/stubs/_site",
    {
      "template.liquid": "",
    }
  );

  tmpl.setTransforms({
    transformName: function (content, outputPath) {
      t.assert.strictEqual(outputPath.endsWith(".html"), true);
      t.assert.strictEqual(!!this.inputPath, true);
      return "OVERRIDE BY A TRANSFORM";
    }
  });

  let renders = await _testCompleteRender(tmpl);
  t.assert.strictEqual(renders[0], "OVERRIDE BY A TRANSFORM");
});

test("Test a transform with pages", async (t) => {
  t.plan(5);

  let tmpl = await getVirtualTemplate(
    "./test/stubs/transform-pages/template.njk",
    "./test/stubs/",
    "./test/stubs/_site",
    {
      "transform-pages/template.njk": `---
pagination:
  data: testdata
  size: 4
testdata:
 - item1
 - item2
 - item3
 - item4
 - item5
 - item6
 - item7
 - item8
---
<ol>{% for item in pagination.items %}<li>{{ item }}</li>{% endfor %}</ol>
`,
    }
  );

  tmpl.setTransforms({
    transformName: function (content, outputPath) {
      // should run twice, one for each page
      t.assert.strictEqual(content.length > 0, true);
      t.assert.strictEqual(outputPath.endsWith(".html"), true);
      return "OVERRIDE BY A TRANSFORM";
    }
  });

  let renders = await _testCompleteRender(tmpl);
  t.assert.strictEqual(renders[0], "OVERRIDE BY A TRANSFORM");
});

test("Test a transform with a layout", async (t) => {
  t.plan(3);

  let tmpl = await getVirtualTemplate(
    "./test/stubs-virtual-nowrite/transform-layout/transform-layout.njk",
    "./test/stubs-virtual-nowrite/",
    "./test/stubs-virtual-nowrite/_site",
    {
      "transform-layout/transform-layout.njk": `---
layout: layout.njk
---
This is content.`,
      "_includes/layout.njk": `<html><body>{{ content | safe }}</body></html>`,
    }
  );

  tmpl.setTransforms({
    transformName: function (content, outputPath) {
      t.assert.strictEqual(content, "<html><body>This is content.</body></html>");
      t.assert.strictEqual(outputPath.endsWith(".html"), true);
      return "OVERRIDE BY A TRANSFORM";
    }
  });

  let renders = await _testCompleteRender(tmpl);
  t.assert.strictEqual(renders[0], "OVERRIDE BY A TRANSFORM");
});

test("Test a single asynchronous transform", async (t) => {
  t.plan(2);

  let tmpl = await getVirtualTemplate(
    "./test/stubs/template.liquid",
    "./test/stubs/",
    "./test/stubs/_site",
    {
      "template.liquid": "",
    }
  );

  tmpl.setTransforms({
    transformName: async function (content, outputPath) {
      t.assert.strictEqual(outputPath.endsWith("template/index.html"), true);

      return new Promise((resolve) => {
        setTimeout(function (str, outputPath) {
          resolve("OVERRIDE BY A TRANSFORM");
        }, 50);
      });
    }
  });

  let renders = await _testCompleteRender(tmpl);
  t.assert.strictEqual(renders[0], "OVERRIDE BY A TRANSFORM");
});

test("Test multiple asynchronous transforms", async (t) => {
  t.plan(3);

  let tmpl = await getVirtualTemplate(
    "./test/stubs/template.liquid",
    "./test/stubs/",
    "./test/stubs/_site",
    {
      "template.liquid": "",
    }
  );

  tmpl.setTransforms({
    transformName1: async function (content, outputPath) {
      t.assert.strictEqual(outputPath.endsWith("template/index.html"), true);

      return new Promise((resolve, reject) => {
        setTimeout(function (str, outputPath) {
          resolve("lowercase transform");
        }, 50);
      });
    },
    // uppercase
    transformName2: async function (str, outputPath) {
      t.assert.strictEqual(outputPath.endsWith("template/index.html"), true);

      return new Promise((resolve, reject) => {
        setTimeout(function () {
          resolve(str.toUpperCase());
        }, 50);
      });
    }
  });

  let renders = await _testCompleteRender(tmpl);
  t.assert.strictEqual(renders[0], "LOWERCASE TRANSFORM");
});

test("Test a linter", async (t) => {
  t.plan(4);

  let tmpl = await getVirtualTemplate(
    "./test/stubs/transform-pages/template.njk",
    "./test/stubs/",
    "./test/stubs/_site",
    {
      "transform-pages/template.njk": `---
pagination:
  data: testdata
  size: 4
testdata:
 - item1
 - item2
 - item3
 - item4
 - item5
 - item6
 - item7
 - item8
---
<ol>{% for item in pagination.items %}<li>{{ item }}</li>{% endfor %}</ol>
`,
    }
  );

  tmpl.addLinter(function (str, inputPath, outputPath) {
    t.assert.strictEqual(inputPath.endsWith("template.njk"), true);
    t.assert.strictEqual(outputPath.endsWith("index.html"), true);
  });

  await _testCompleteRender(tmpl);
});

test("Front Matter Tags (Single)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/templatetest-frontmatter/single.njk",
    "./test/stubs/",
    "dist",
    {
      "templatetest-frontmatter/single.njk": `---
tags: single-tag
---
{% if tags.includes("single-tag") %}Has single-tag{% endif %}`,
    }
  );
  let { data: frontmatter } = await tmpl.getFrontMatterData();
  t.assert.deepStrictEqual(frontmatter.tags, ["single-tag"]);

  let fulldata = await tmpl.getData();
  t.assert.deepStrictEqual(fulldata.tags, ["single-tag"]);

  let pages = await getRenderedTmpls(tmpl, fulldata);
  t.assert.strictEqual(pages[0].templateContent.trim(), "Has single-tag");
});

test("Front Matter Tags (Multiple)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/templatetest-frontmatter/multiple.njk",
    "./test/stubs/",
    "dist",
    {
      "templatetest-frontmatter/multiple.njk": `---
tags:
  - multi-tag
  - multi-tag-2
---
{% if tags.includes("multi-tag-2") %}Has multi-tag-2{% endif %}`,
    }
  );
  let { data: frontmatter } = await tmpl.getFrontMatterData();
  t.assert.deepStrictEqual(frontmatter.tags, ["multi-tag", "multi-tag-2"]);

  let fulldata = await tmpl.getData();
  t.assert.deepStrictEqual(fulldata.tags, ["multi-tag", "multi-tag-2"]);

  let pages = await getRenderedTmpls(tmpl, fulldata);
  t.assert.strictEqual(pages[0].templateContent.trim(), "Has multi-tag-2");
});

test("Front matter date with quotes (liquid), issue #258", async (t) => {
let eleventyConfig = await getTemplateConfigInstanceCustomCallback({
    input: "test/stubs-virtual-nowrite",
    output: "dist"
  }, function(cfg) {
    cfg.addTemplate("test.liquid", `---
mydate: 2009-04-15T12:34:34+01:00
---
{{ mydate | date: "%Y-%m-%d" }}`);

    const YAML_SCHEMA = yaml.CORE_SCHEMA.withTags(yaml.timestampTag);
    const YAML_LOAD = (str, options) => yaml.load(str, Object.assign({ schema: YAML_SCHEMA }, options));

    cfg.setFrontMatterParsingOptions({
      engines: {
        yaml: YAML_LOAD,
      }
    })
  });

  let dataObj = new TemplateData(eleventyConfig);
  let tmpl = await getNewTemplate(
    "./test/stubs-virtual-nowrite/test.liquid",
    "./test/stubs-virtual-nowrite/",
    "dist",
    dataObj,
    null,
    eleventyConfig
  );

  let data = await tmpl.getData();
  t.assert.strictEqual(data.mydate.toISOString(), "2009-04-15T11:34:34.000Z");

  let pages = await getRenderedTmpls(tmpl, data);
  t.assert.strictEqual(pages[0].templateContent.trim(), "2009-04-15");
});

test("Front matter date with quotes (njk), issue #258", async (t) => {
  let eleventyConfig = await getTemplateConfigInstanceCustomCallback({
    input: "test/stubs-virtual-nowrite",
    output: "dist"
  }, function(cfg) {
    cfg.addTemplate("test.njk", `---
mydate: 2009-04-15T01:34:34+01:00
---
{{ mydate.toISOString() }}`);

    const YAML_SCHEMA = yaml.CORE_SCHEMA.withTags(yaml.timestampTag);
    const YAML_LOAD = (str, options) => yaml.load(str, Object.assign({ schema: YAML_SCHEMA }, options));

    cfg.setFrontMatterParsingOptions({
      engines: {
        yaml: YAML_LOAD,
      }
    })
  });

  let dataObj = new TemplateData(eleventyConfig);
  let tmpl = await getNewTemplate(
    "./test/stubs-virtual-nowrite/test.njk",
    "./test/stubs-virtual-nowrite/",
    "dist",
    dataObj,
    null,
    eleventyConfig
  );

  let data = await tmpl.getData();
  t.assert.strictEqual(data.mydate.toISOString(), "2009-04-15T00:34:34.000Z");

  let pages = await getRenderedTmpls(tmpl, data);
  t.assert.strictEqual(pages[0].templateContent.trim(), "2009-04-15T00:34:34.000Z");
});

test("Data Cascade (Deep merge)", async (t) => {
  let eleventyConfig = await getTemplateConfigInstanceCustomCallback({
    input: "test",
    output: "dist"
  }, function(cfg) {
    // Default changed in 1.0
    // cfg.setDataDeepMerge(true);
  });

  let dataObj = new TemplateData(eleventyConfig);
  dataObj.extensionMap = new ExtensionMap(eleventyConfig);
  dataObj.setProjectUsingEsm(true);
  dataObj.setFileSystemSearch(new FileSystemSearch());
  await dataObj.getGlobalData();

  let tmpl = await getNewTemplate(
    "./test/stubs/data-cascade/template.njk",
    "./test/",
    "./dist",
    dataObj,
    null,
    eleventyConfig
  );

  let data = await tmpl.getData();
  t.assert.deepStrictEqual(Object.keys(data).sort(), [
    "buildawesome",
    "datafile",
    "eleventy",
    "frontmatter",
    "page",
    "parent",
    "pkg",
    "tags",
  ]);

  t.assert.deepStrictEqual(Object.keys(data.parent).sort(), ["child", "datafile", "frontmatter"]);

  t.assert.strictEqual(data.parent.child, -2);
});

test("Data Cascade Tag Merge (Deep merge)", async (t) => {
  let eleventyConfig = await getTemplateConfigInstanceCustomCallback({
    input: "test/stubs",
    output: "dist"
  }, function(cfg) {
    // Default changed in 1.0
    // cfg.setDataDeepMerge(true);
  });

  let dataObj = new TemplateData(eleventyConfig);
  dataObj.extensionMap = new ExtensionMap(eleventyConfig);
  dataObj.setProjectUsingEsm(true);
  dataObj.setFileSystemSearch(new FileSystemSearch());
  await dataObj.getGlobalData();

  let tmpl = await getNewTemplate(
    "./test/stubs/data-cascade/template.njk",
    "./test/stubs/",
    "./dist",
    dataObj,
    null,
    eleventyConfig
  );

  let data = await tmpl.getData();
  t.assert.deepStrictEqual(data.tags.sort(), ["tagA", "tagB", "tagC", "tagD"]);
});

test("Data Cascade Tag Merge (Deep Merge - Deduplication)", async (t) => {
  let eleventyConfig = await getTemplateConfigInstanceCustomCallback({
    input: "test/stubs",
    output: "dist"
  }, function(cfg) {
    // Default changed in 1.0
    // cfg.setDataDeepMerge(true);
  });

  let dataObj = new TemplateData(eleventyConfig);
  dataObj.extensionMap = new ExtensionMap(eleventyConfig);
  dataObj.setProjectUsingEsm(true);
  dataObj.setFileSystemSearch(new FileSystemSearch());
  await dataObj.getGlobalData();

  let tmpl = await getNewTemplate(
    "./test/stubs/data-cascade/template.njk",
    "./test/stubs/",
    "./dist",
    dataObj,
    null,
    eleventyConfig
  );

  let data = await tmpl.getData();
  t.assert.deepStrictEqual(data.tags.sort(), ["tagA", "tagB", "tagC", "tagD"]);
});

test('Local data inherits tags string ([tags] vs "tags") Deep Merge', async (t) => {
  let eleventyConfig = await getTemplateConfigInstanceCustomCallback({
    input: "test/stubs",
    output: "dist"
  }, function(cfg) {
    // Default changed in 1.0
    // cfg.setDataDeepMerge(true);
  });

  let dataObj = new TemplateData(eleventyConfig);
  dataObj.extensionMap = new ExtensionMap(eleventyConfig);
  dataObj.setProjectUsingEsm(true);
  dataObj.setFileSystemSearch(new FileSystemSearch());
  await dataObj.getGlobalData();

  let tmpl = await getNewTemplate(
    "./test/stubs/local-data-tags/component.njk",
    "./test/stubs/",
    "./dist",
    dataObj,
    null,
    eleventyConfig
  );

  let data = await tmpl.getData();
  t.assert.deepStrictEqual(data.tags.sort(), ["tag1", "tag2", "tag3"]);
});

test("Throws a Premature Template Content Error (njk)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/prematureTemplateContent/test.njk",
    "./test/stubs/",
    "./test/stubs/_site",
    { "prematureTemplateContent/test.njk": PREMATURE_TEMPLATES["test.njk"] }
  );

  let data = await tmpl.getData();
  let mapEntries = await tmpl.getTemplates(data);
  let error;
  t.assert.throws(() => {
    mapEntries[0].templateContent;
  }, (err) => {
  	error = err;
  	return true;
  });
  t.assert.strictEqual(ErrorUtil.isPrematureTemplateContentError(error), true);
});

// Renders like TemplateMap (no layouts) so the error comes from the template, not the page entry’s own templateContent.
async function getPrematureErrorFromRendering(t, inputPath, configCallback) {
  let sampleRead = false;
  let fileName = inputPath.split("/").pop();
  let eleventyConfig = await getVirtualConfig({}, { [inputPath]: PREMATURE_TEMPLATES[fileName] }, configCallback);
  let tmpl = await getNewTemplate(inputPath, "./test/stubs/", "./test/stubs/_site", null, null, eleventyConfig);

  let data = await tmpl.getData();
  await tmpl.getTemplateMapEntry(data);

  let sample = {
    get templateContent() {
      sampleRead = true;
      throw new TemplateContentPrematureUseError(`Tried to use templateContent too early (${inputPath})`);
    },
  };
  let pageEntries = await tmpl.getTemplates({ page: {}, sample, samples: [sample], collections: { all: [sample] } });
  let error;
  await t.assert.rejects(async () => {
    await tmpl.renderPageEntryWithoutLayout(pageEntries[0]);
  }, (err) => {
  	error = err;
  	return true;
  });
  t.assert.strictEqual(sampleRead, true);
  return error;
}

test("Throws a Premature Template Content Error from rendering (njk)", async (t) => {
  let error = await getPrematureErrorFromRendering(t, "./test/stubs/prematureTemplateContent/test.njk");
  t.assert.strictEqual(ErrorUtil.isPrematureTemplateContentError(error), true);
});

test("Throws a Premature Template Content Error from rendering (liquid)", async (t) => {
  let error = await getPrematureErrorFromRendering(t, "./test/stubs/prematureTemplateContent/test.liquid");
  t.assert.strictEqual(ErrorUtil.isPrematureTemplateContentError(error), true);
});

test("Recognizes a Premature Template Content Error wrapped by a Nunjucks filter", async (t) => {
  let error = await getPrematureErrorFromRendering(t, "./test/stubs/prematureTemplateContent/filter.njk", function (cfg) {
    cfg.addFilter("renderedContent", (items) => items[0].templateContent);
  });
  t.assert.strictEqual(ErrorUtil.isPrematureTemplateContentError(error), true);
});

test("Recognizes a Premature Template Content Error wrapped by a Nunjucks filter (dev: false)", async (t) => {
  let error = await getPrematureErrorFromRendering(t, "./test/stubs/prematureTemplateContent/filter.njk", function (cfg) {
    cfg.setNunjucksEnvironmentOptions({ dev: false });
    cfg.addFilter("renderedContent", (items) => items[0].templateContent);
  });
  t.assert.strictEqual(ErrorUtil.isPrematureTemplateContentError(error), true);
});

test("Recognizes a Premature Template Content Error wrapped by a custom extension (#2328)", async (t) => {
  let error = await getPrematureErrorFromRendering(t, "./test/stubs/prematureTemplateContent/test.wrapped", function (cfg) {
    cfg.addExtension("wrapped", {
      compile: function () {
        return function (data) {
          try {
            return data.sample.templateContent;
          } catch (e) {
            throw new Error("Custom engine failed", { cause: e });
          }
        };
      },
    });
  });
  t.assert.strictEqual(ErrorUtil.isPrematureTemplateContentError(error), true);
});

test("Premature Template Content Error detection handles cycles", (t) => {
  let error = new Error("Outer error");
  let cause = new Error("Inner error");
  error.cause = cause;
  cause.cause = error;

  t.assert.strictEqual(ErrorUtil.isPrematureTemplateContentError(error), false);
});

test("Throws a Premature Template Content Error (liquid)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/prematureTemplateContent/test.liquid",
    "./test/stubs/",
    "./test/stubs/_site",
    { "prematureTemplateContent/test.liquid": PREMATURE_TEMPLATES["test.liquid"] }
  );

  let data = await tmpl.getData();
  let mapEntries = await tmpl.getTemplates(data);
  let error;
  t.assert.throws(() => {
    mapEntries[0].templateContent;
  }, (err) => {
  	error = err;
  	return true;
  });
  t.assert.strictEqual(ErrorUtil.isPrematureTemplateContentError(error), true);
});

test("Throws a Premature Template Content Error (11ty.js)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/prematureTemplateContent/test.11ty.cjs",
    "./test/stubs/",
    "./test/stubs/_site",
    { "prematureTemplateContent/test.11ty.cjs": PREMATURE_TEMPLATES["test.11ty.cjs"] }
  );

  let data = await tmpl.getData();
  let mapEntries = await tmpl.getTemplates(data);
  let error;
  t.assert.throws(() => {
    mapEntries[0].templateContent;
  }, (err) => {
  	error = err;
  	return true;
  });
  t.assert.strictEqual(ErrorUtil.isPrematureTemplateContentError(error), true);
});

test("Throws a Premature Template Content Error (md)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/prematureTemplateContent/test.md",
    "./test/stubs/",
    "./test/stubs/_site",
    { "prematureTemplateContent/test.md": PREMATURE_TEMPLATES["test.md"] }
  );

  let data = await tmpl.getData();
  let mapEntries = await tmpl.getTemplates(data);
  let error;
  t.assert.throws(() => {
    mapEntries[0].templateContent;
  }, (err) => {
  	error = err;
  	return true;
  });
  t.assert.strictEqual(ErrorUtil.isPrematureTemplateContentError(error), true);
});

test("Throws a Premature Template Content Error from rendering (md)", async (t) => {
  let error = await getPrematureErrorFromRendering(t, "./test/stubs/prematureTemplateContent/test.md");
  t.assert.strictEqual(ErrorUtil.isPrematureTemplateContentError(error), true);
});

test("Issue 413 weird date format", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs-virtual-nowrite/date-frontmatter.md",
    "./test/stubs-virtual-nowrite/",
    "./dist",
    {
      "date-frontmatter.md": `---
subtitle: New doc page
date: 2019-03-13 20:18:42 +0000
tags:
  - docs
---
`,
    }
  );

  await t.assert.rejects(async function () {
    await tmpl.getData();
  }, {
    message: "Data cascade value for `date` (2019-03-13 20:18:42 +0000) is invalid for ./test/stubs-virtual-nowrite/date-frontmatter.md"
  });
});

test("Custom Front Matter Parsing Options", async (t) => {
  let eleventyConfig = await getVirtualConfig({}, { "test/stubs/custom-frontmatter/template.njk": CUSTOM_FRONT_MATTER_TEMPLATES["template.njk"] }, function(cfg) {
    cfg.setFrontMatterParsingOptions({
      excerpt: true,
    })
  });
  let tmpl = await getNewTemplate(
    "./test/stubs/custom-frontmatter/template.njk",
    "./test/stubs/",
    "./dist",
    undefined,
    undefined,
    eleventyConfig,
  );

  let frontmatter = await tmpl._testGetFrontMatter();

  t.assert.strictEqual(frontmatter.data.front, "hello");

  t.assert.strictEqual(frontmatter.excerpt.trim(), "This is an excerpt.");
  t.assert.strictEqual(
    normalizeNewLines(frontmatter.content.trim()),
    `This is an excerpt.
This is content.`
  );

  let fulldata = await tmpl.getData();
  t.assert.strictEqual(fulldata.page.excerpt.trim(), "This is an excerpt.");
});

test("Custom Front Matter Parsing Options (using alias)", async (t) => {
  let eleventyConfig = await getVirtualConfig({}, { "test/stubs/custom-frontmatter/template.njk": CUSTOM_FRONT_MATTER_TEMPLATES["template.njk"] }, function(cfg) {
    cfg.setFrontMatterParsingOptions({
      excerpt: true,
      excerpt_alias: "my_excerpt",
    })
  });

  let tmpl = await getNewTemplate(
    "./test/stubs/custom-frontmatter/template.njk",
    "./test/stubs/",
    "./dist",
    undefined,
    undefined,
    eleventyConfig,
  );

  let frontmatter = await tmpl._testGetFrontMatter();
  t.assert.strictEqual(frontmatter.data.front, "hello");

  t.assert.strictEqual(
    normalizeNewLines(frontmatter.content.trim()),
    `This is an excerpt.
This is content.`
  );

  let fulldata = await tmpl.getData();
  t.assert.strictEqual(fulldata.my_excerpt.trim(), "This is an excerpt.");
});

test("Custom Front Matter Parsing Options (no newline before excerpt separator)", async (t) => {
  let eleventyConfig = await getVirtualConfig({}, { "test/stubs/custom-frontmatter/template-newline1.njk": CUSTOM_FRONT_MATTER_TEMPLATES["template-newline1.njk"] }, function(cfg) {
    cfg.setFrontMatterParsingOptions({
      excerpt: true,
    })
  });
  let tmpl = await getNewTemplate(
    "./test/stubs/custom-frontmatter/template-newline1.njk",
    "./test/stubs/",
    "./dist",
    undefined,
    undefined,
    eleventyConfig,
  );

  let frontmatter = await tmpl._testGetFrontMatter();
  t.assert.strictEqual(frontmatter.data.front, "hello");

  t.assert.strictEqual(frontmatter.excerpt.trim(), "This is an excerpt.");
  t.assert.strictEqual(
    normalizeNewLines(frontmatter.content.trim()),
    `This is an excerpt.
This is content.`
  );

  let fulldata = await tmpl.getData();
  t.assert.strictEqual(fulldata.page.excerpt.trim(), "This is an excerpt.");
});

test("Custom Front Matter Parsing Options (no newline after excerpt separator)", async (t) => {
  let eleventyConfig = await getVirtualConfig({}, { "test/stubs/custom-frontmatter/template-newline3.njk": CUSTOM_FRONT_MATTER_TEMPLATES["template-newline3.njk"] }, function(cfg) {
    cfg.setFrontMatterParsingOptions({
      excerpt: true,
    })
  });
  let tmpl = await getNewTemplate(
    "./test/stubs/custom-frontmatter/template-newline3.njk",
    "./test/stubs/",
    "./dist",
    undefined,
    undefined,
    eleventyConfig,
  );

  let frontmatter = await tmpl._testGetFrontMatter();
  t.assert.strictEqual(
    normalizeNewLines(frontmatter.content.trim()),
    `This is an excerpt.
This is content.`
  );
});

test("Custom Front Matter Parsing Options (no newlines before or after excerpt separator)", async (t) => {
  let eleventyConfig = await getVirtualConfig({}, { "test/stubs/custom-frontmatter/template-newline2.njk": CUSTOM_FRONT_MATTER_TEMPLATES["template-newline2.njk"] }, function(cfg) {
    cfg.setFrontMatterParsingOptions({
      excerpt: true,
    })
  });

  let tmpl = await getNewTemplate(
    "./test/stubs/custom-frontmatter/template-newline2.njk",
    "./test/stubs/",
    "./dist",
    undefined,
    undefined,
    eleventyConfig
  );

  let frontmatter = await tmpl._testGetFrontMatter();
  t.assert.strictEqual(frontmatter.content.trim(), "This is an excerpt.This is content.");
});

test("Custom Front Matter Parsing Options (html comment separator)", async (t) => {
  let eleventyConfig = await getVirtualConfig({}, { "test/stubs/custom-frontmatter/template-excerpt-comment.njk": CUSTOM_FRONT_MATTER_TEMPLATES["template-excerpt-comment.njk"] }, function(cfg) {
    cfg.setFrontMatterParsingOptions({
      excerpt: true,
      excerpt_separator: "<!-- excerpt -->",
    })
  });
  let tmpl = await getNewTemplate(
    "./test/stubs/custom-frontmatter/template-excerpt-comment.njk",
    "./test/stubs/",
    "./dist",
    undefined,
    undefined,
    eleventyConfig
  );

  let frontmatter = await tmpl._testGetFrontMatter();
  t.assert.strictEqual(frontmatter.data.front, "hello");

  t.assert.strictEqual(frontmatter.excerpt.trim(), "This is an excerpt.");
  t.assert.strictEqual(
    normalizeNewLines(frontmatter.content.trim()),
    `This is an excerpt.
This is content.`
  );

  let fulldata = await tmpl.getData();
  t.assert.strictEqual(fulldata.page.excerpt.trim(), "This is an excerpt.");
});

test("Custom Front Matter Parsing Options (using TOML)", async (t) => {
  // Currently fails on Windows, needs https://github.com/jonschlinkert/gray-matter/issues/92
  let tmpl = await getVirtualTemplate(
    "./test/stubs/custom-frontmatter/template-toml.njk",
    "./test/stubs/",
    "./dist",
    { "custom-frontmatter/template-toml.njk": CUSTOM_FRONT_MATTER_TEMPLATES["template-toml.njk"] }
  );
  tmpl.config.frontMatterParsingOptions = {
    engines: {
      toml: TOML.parse.bind(TOML),
    },
  };

  let frontmatter = await tmpl._testGetFrontMatter();
  t.assert.deepStrictEqual(frontmatter.data, {
    front: "hello",
  });
  t.assert.strictEqual(frontmatter.content.trim(), "This is content.");

  let fulldata = await tmpl.getData();
  t.assert.strictEqual(fulldata.front, "hello");
});

test("global variable with dashes Issue #567 (liquid)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/global-dash-variable.liquid",
    "./test/stubs/",
    "./dist",
    {
      "global-dash-variable.liquid": `---
is-it-tasty: Yes
---
{{ is-it-tasty }}`,
    }
  );

  let data = await tmpl.getData();
  t.assert.strictEqual(data["is-it-tasty"], "Yes");

  let pages = await getRenderedTmpls(tmpl, data);
  t.assert.strictEqual(pages[0].templateContent.trim(), "Yes");
});

test("Issue #446: Layout has a permalink with a different template language than content", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs-virtual-nowrite/test.md",
    "./test/stubs-virtual-nowrite/",
    "dist",
    {
      "test.md": `---
layout: test.njk
templateEngineOverride: md
---

# Title
`,
      "_includes/test.njk": `---
permalink: "/{{ page.fileSlug }}/"
---
{{ content }}`,
    }
  );

  let data = await tmpl.getData();
  // this call is needed for page data to be added
  let pages = await getRenderedTmpls(tmpl, data);

  t.assert.strictEqual(data.permalink, "/{{ page.fileSlug }}/");
  t.assert.strictEqual(data.page.url, "/test/");
});

test("Get Layout Chain", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs-virtual-nowrite/test.njk",
    "./test/stubs-virtual-nowrite/",
    "./dist",
    {
      "test.njk": `---
layout: base.njk
---`,
      "_includes/base.njk": `---
layout: parent.njk
---`,
      "_includes/parent.njk": ``,
    }
  );

  let data = await tmpl.getData();
  let layout = tmpl.getLayout(data.layout);

  t.assert.deepStrictEqual(await layout.getLayoutChain(), [
    "./test/stubs-virtual-nowrite/_includes/base.njk",
    "./test/stubs-virtual-nowrite/_includes/parent.njk",
  ]);
});

test("Engine Singletons", async (t) => {
  let eleventyConfig = await getVirtualConfig({
    input: "test/stubs-virtual-nowrite",
    output: "dist"
  }, {
    "first.njk": "",
    "second.njk": "",
  });

  let map = new ExtensionMap(eleventyConfig);
  map.engineManager = new TemplateEngineManager(eleventyConfig);
  map.setFormats(["njk"]);
  let tmpl1 = await getNewTemplate(
    "./test/stubs-virtual-nowrite/first.njk",
    "./test/stubs-virtual-nowrite/",
    "./dist",
    null,
    map,
    eleventyConfig
  );
  let tmpl2 = await getNewTemplate(
    "./test/stubs-virtual-nowrite/second.njk",
    "./test/stubs-virtual-nowrite/",
    "./dist",
    null,
    map,
    eleventyConfig
  );

  t.assert.deepStrictEqual(tmpl1.engine, tmpl2.engine);
});

test("Make sure layout cache takes new changes during watch (nunjucks)", async (t) => {
  let filePath = "./test/stubs-layout-cache/_includes/include-script-1.js";

  fs.writeFileSync(filePath, `alert("hi");`, "utf8");

  let tmpl = await getNewTemplate(
    "./test/stubs-layout-cache/test.njk",
    "./test/stubs-layout-cache/",
    "./dist"
  );

  let data = await tmpl.getData();

  t.assert.strictEqual((await renderTemplate(tmpl, data)).trim(), '<script>alert("hi");</script>');

  fs.writeFileSync(filePath, `alert("bye");`, "utf8");

  tmpl.config.events.emit("buildawesome#templatemodified", filePath);

  t.assert.strictEqual((await renderTemplate(tmpl, data)).trim(), '<script>alert("bye");</script>');
});

test("Make sure layout cache takes new changes during watch (liquid)", async (t) => {
  let filePath = "./test/stubs-layout-cache/_includes/include-script-2.js";
  fs.writeFileSync(filePath, `alert("hi");`, "utf8");

  let tmpl = await getNewTemplate(
    "./test/stubs-layout-cache/test.liquid",
    "./test/stubs-layout-cache/",
    "./dist"
  );

  let data = await tmpl.getData();

  t.assert.strictEqual((await renderTemplate(tmpl, data)).trim(), '<script>alert("hi");</script>');

  fs.writeFileSync(filePath, `alert("bye");`, "utf8");

  // Trigger that the file has changed
  tmpl.internalTriggerTemplateModifiedPath(filePath);

  t.assert.strictEqual((await renderTemplate(tmpl, data)).trim(), '<script>alert("bye");</script>');
});

test("Add Extension via Configuration (txt file)", async (t) => {
  let eleventyConfig = await getTemplateConfigInstanceCustomCallback({
    input: "test/stubs",
    output: "dist"
  }, function(cfg) {
    cfg.addExtension("txt", {
      isIncrementalMatch: function (incrementalFilePath) {
        // do some kind of check
        return this.inputPath === incrementalFilePath;
      },
      compile: function (str, inputPath) {
        // plaintext
        return function (data) {
          return str;
        };
      },
    });
  });

  let map = new ExtensionMap(eleventyConfig);
  map.engineManager = new TemplateEngineManager(eleventyConfig);
  map.setFormats([]);
  let tmpl = await getNewTemplate(
    "./test/stubs/default.txt",
    "./test/stubs/",
    "./dist",
    null,
    map,
    eleventyConfig
  );

  let extensions = tmpl.getExtensionEntries();
  t.assert.deepStrictEqual(extensions[0].key, "txt");
  t.assert.deepStrictEqual(extensions[0].extension, "txt");

  t.assert.ok(tmpl.isFileRelevantToThisTemplate("./test/stubs/default.txt"));
  t.assert.ok(!(tmpl.isFileRelevantToThisTemplate("./test/stubs/default2.txt")));
  t.assert.ok(!(tmpl.isFileRelevantToThisTemplate("./test/stubs/default.njk")));

  t.assert.ok(
    tmpl.isFileRelevantToThisTemplate("./test/stubs/default.txt", {
      isFullTemplate: true,
    })
  );
  t.assert.ok(!(tmpl.isFileRelevantToThisTemplate("./test/stubs/default2.txt", {
      isFullTemplate: true,
    })));
  t.assert.ok(!(tmpl.isFileRelevantToThisTemplate("./test/stubs/default.njk", {
      isFullTemplate: true,
    })));
});

test("permalink object with build", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/permalink-build/permalink-build.md",
    "./test/stubs/",
    "./test/stubs/_site",
    {
      "permalink-build/permalink-build.md": `---
permalink:
  build: /url/
---

This should be the same as \`permalink: /url/\`
`,
    }
  );
  let data = await tmpl.getData();
  t.assert.strictEqual(await tmpl.getRawOutputPath(data), "/url/index.html");
  t.assert.strictEqual(await tmpl.getOutputHref(data), "/url/");

  let link = await tmpl._getLink({ permalink: { build: false } });
  t.assert.strictEqual(await link.toOutputPath(), false);
});

test("Permalink object without build throws", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/permalink-empty-object/empty-object.md",
    "./test/stubs/",
    "./test/stubs/_site",
    {
      "permalink-empty-object/empty-object.md": `---
permalink: {}
---

This should be the same as if permalink was not set at all.
`,
    }
  );

  await t.assert.rejects(() => tmpl._getLink({ permalink: { someotherkey: "/build/" } }), {
    message: /Permalink objects/,
  });
});

test("Permalink is an object but an empty object (inherit default behavior)", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/permalink-empty-object/empty-object.md",
    "./test/stubs/",
    "./test/stubs/_site",
    {
      "permalink-empty-object/empty-object.md": `---
permalink: {}
---

This should be the same as if permalink was not set at all.
`,
    }
  );
  let data = await tmpl.getData();

  let outputHref = await tmpl.getOutputHref(data);
  t.assert.strictEqual(outputHref, "/permalink-empty-object/empty-object/");

  let outputLink = await tmpl.getRawOutputPath(data);
  t.assert.strictEqual(outputLink, "permalink-empty-object/empty-object/index.html");

  let outputPath = await tmpl.getOutputPath(data);
  t.assert.strictEqual(outputPath, "./test/stubs/_site/permalink-empty-object/empty-object/index.html");

  let { href, rawPath, path } = await tmpl.getOutputLocations(data);
  t.assert.strictEqual(href, "/permalink-empty-object/empty-object/");
  t.assert.strictEqual(rawPath, "permalink-empty-object/empty-object/index.html");
  t.assert.strictEqual(path, "./test/stubs/_site/permalink-empty-object/empty-object/index.html");
});

for (let [name, file, content] of [
  ["eleventyComputed returns permalink object Issue #1898", "eleventycomputed-object", {
    data: {
      lang: "en",
      eleventyComputed: {
        permalink: {
          build: function (data) {
            return `/i18n/${data.lang}/`;
          },
        },
      },
    },
  }],
  ["eleventyComputed returns nested permalink object Issue #1898", "eleventycomputed-nested-object", {
    data: {
      lang: "en",
      eleventyComputed: {
        permalink: function (data) {
          return {
            build: `/i18n/${data.lang}/`,
          };
        },
      },
    },
  }],
  ["eleventyComputed returns permalink object using permalink string (with replace) Issue #1898", "eleventycomputed-object-replace", {
    data: {
      lang: "en",
      permalink: "/i18n/{{lang}}/",
      eleventyComputed: {
        permalink: function (data) {
          return {
            build: data.permalink.replace("{{lang}}", "en"),
          };
        },
      },
    },
  }],
]) {
  test(name, async (t) => {
    let tmpl = await getVirtualTemplate(
      `./test/stubs-virtual-nowrite/${file}.11ty.cjs`,
      "./test/stubs-virtual-nowrite/",
      "./test/stubs/stubs-computed-permalink/_site",
      { [`${file}.11ty.cjs`]: content }
    );

    let data = await tmpl.getData();
    let [page] = await tmpl.getTemplates(data);

    t.assert.strictEqual(page.url, "/i18n/en/");
    t.assert.strictEqual(page.outputPath, "./test/stubs/stubs-computed-permalink/_site/i18n/en/index.html");
  });
}

test("page.templateSyntax works with templateEngineOverride", async (t) => {
  let tmpl = await getVirtualTemplate(
    "./test/stubs/overrides/page-templatesyntax.md",
    "./test/stubs/",
    "./dist",
    {
      "overrides/page-templatesyntax.md": `---
templateEngineOverride: njk,md
---

{{ page.templateSyntax }}
`,
    }
  );

  t.assert.strictEqual((await renderTemplate(tmpl, await tmpl.getData())).trim(), "<p>njk,md</p>");
});

// Inspired by https://github.com/11ty/eleventy/pull/1691
test("Error messaging, returning literals (not objects) from custom data extension", async (t) => {
  let eleventyConfig = await getTemplateConfigInstanceCustomCallback({
    input: "test/stubs-1691",
    output: "dist"
  }, function(cfg) {
    cfg.addDataExtension("txt", {
      parser: (s) => s,
    });
  });

  let dataObj = new TemplateData(eleventyConfig);
  dataObj.extensionMap = new ExtensionMap(eleventyConfig);
  dataObj.setProjectUsingEsm(true);

  let tmpl = await getNewTemplate(
    "./test/stubs-1691/template.njk",
    "./test/stubs-1691/",
    "dist",
    dataObj,
    null,
    eleventyConfig
  );

  let data = await tmpl.getData();
  t.assert.strictEqual(data.str, "Testing");
});
