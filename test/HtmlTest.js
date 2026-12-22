import test from "node:test";

import Eleventy from "../src/Core.js";
import { html, raw } from "@11ty/eleventy/utils/html";
import { DataMap, LocationFactory } from "../src/Data/DataSourceLocation.js";

test("html escapes values", (t) => {
  t.assert.strictEqual(
    html`<a title="${`"'`}">${"<b>&amp;</b>"}</a>`.toString(),
    `<a title="&quot;&apos;">&lt;b&gt;&amp;amp;&lt;/b&gt;</a>`,
  );
});

test("html does not escape nested html or raw()", (t) => {
  t.assert.strictEqual(
    html`<ul>${["<", ">"].map((item) => html`<li>${item}</li>`)}</ul>${raw("<hr>")}`.toString(),
    "<ul><li>&lt;</li><li>&gt;</li></ul><hr>",
  );
});

test("html omits null, undefined, and false", (t) => {
  t.assert.strictEqual(html`${null}${undefined}${false}${true}${0}${""}`.toString(), "true0");
  t.assert.strictEqual(raw(undefined).toString(), "");
});

test("html throws on promises and invalid escape sequences", (t) => {
  t.assert.throws(() => html`${Promise.resolve("")}`, /use `await` first/);
  t.assert.throws(() => html`\u{nope}`, /Invalid escape sequence/);
});

test("html uses the real value of located data", (t) => {
  // Located values only reach templates through a data map, which activates unwrapping
  new DataMap();
  let located = (value) => LocationFactory(value, "./data.json", "key");
  t.assert.strictEqual(html`${located("<")}${located(false)}${raw(located("<"))}`.toString(), "&lt;<");
});

for (let extension of ["11ty.js", "server.js"]) {
  test(`html in ${extension} templates, async layouts, and shortcodes`, async (t) => {
    let elev = new Eleventy("./test/stubs-virtual-nowrite/", "", {
      config($config) {
        $config.addShortcode("hr", (title) => html`<hr title="${title}">`);
        $config.addTemplate(`_includes/layout.${extension}`, {
          render: async (data) => html`<main>${raw(data.content)}</main>`,
        });
        let data = { layout: `layout.${extension}`, title: "<" };
        $config.addTemplate(`js.${extension}`, { data, render: (data, { hr }) => html`${data.title}${hr("<")}` });
        $config.addTemplate("liquid.liquid", `{% hr "<" %}`, data);
        $config.addTemplate("njk.njk", `{% hr "<" %}`, data);
      }
    });
    elev.disableLogger();

    let results = await elev.toJSON();
    t.assert.deepStrictEqual(Object.fromEntries(results.map(({ url, content }) => [url, content])), {
      "/js/": `<main>&lt;<hr title="&lt;"></main>`,
      "/liquid/": `<main><hr title="&lt;"></main>`,
      "/njk/": `<main><hr title="&lt;"></main>`,
    });
  });
}
