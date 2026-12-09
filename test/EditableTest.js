import test from "node:test";

import {
  normalizeEditable,
  getLockedKeys,
  resolveChoices,
  getEditablePath,
  findEditableEntry,
  validateEditableDefinition,
} from "../src/Data/Editable.js";

test("Normalizes `$editable`, dropping keys set to false or locked", (t) => {
  t.assert.strictEqual(normalizeEditable(undefined), null);
  t.assert.deepStrictEqual(normalizeEditable(["title", "date"]), { title: {}, date: {} });
  t.assert.deepStrictEqual(normalizeEditable({ title: true, date: false, url: { locked: true }, description: { type: "textarea" } }), {
    title: {},
    description: { type: "textarea" },
  });
  t.assert.deepStrictEqual(normalizeEditable({}), {});
  // `tags` is a `list`
  t.assert.deepStrictEqual(normalizeEditable({ tags: { type: "tags" } }), { tags: { type: "list" } });
});

test("Lists the keys `$editable` locks", (t) => {
  t.assert.deepStrictEqual(getLockedKeys(undefined), []);
  t.assert.deepStrictEqual(getLockedKeys(["title"]), []);
  t.assert.deepStrictEqual(getLockedKeys({ title: {}, content: { locked: true }, url: { locked: false } }), ["content"]);
});

test("Resolves `choices` to ids and labels: text values, `{ id: label }`, or a path in the data", (t) => {
  let data = {
    authorsById: { zach: { name: "Zach" }, ana: { name: "Ana" } },
    site: { categories: [{ slug: "icons", title: "Icons" }, { slug: "news" }, { title: "No id" }] },
  };
  t.assert.strictEqual(resolveChoices({}, data), undefined);
  t.assert.deepStrictEqual(resolveChoices({ choices: ["a"] }), [{ id: "a", label: "a" }]);
  t.assert.deepStrictEqual(resolveChoices({ choices: { s: "Small" } }), [{ id: "s", label: "Small" }]);
  t.assert.deepStrictEqual(resolveChoices({ choices: "authorsById", choiceLabel: "name" }, data), [
    { id: "zach", label: "Zach" },
    { id: "ana", label: "Ana" },
  ]);
  // Labeled by its id where it has no label, and left out where it has no id
  t.assert.deepStrictEqual(resolveChoices({ choices: "site.categories", choiceId: "slug", choiceLabel: "title" }, data), [
    { id: "icons", label: "Icons" },
    { id: "news", label: "news" },
  ]);
  t.assert.deepStrictEqual(resolveChoices({ choices: "missing" }, data), []);
});

test("Names the properties along a selector", (t) => {
  t.assert.deepStrictEqual(getEditablePath("metadata.links[0].url"), ["metadata", "links", "url"]);
  t.assert.deepStrictEqual(getEditablePath('["my-key"].a'), ["my-key", "a"]);
});

test("Finds mistakes in a `$editable` definition", (t) => {
  t.assert.deepStrictEqual(validateEditableDefinition({ title: true, date: { type: "date", required: true }, tags: { type: "tags" } }), []);
  let keys = validateEditableDefinition({
    a: { type: "textraea" },
    b: { maxLength: "20" },
    c: { requried: true },
    d: { type: "color" },
    e: { pattern: "(" },
    f: "yes",
  }).map(({ key }) => key);
  t.assert.deepStrictEqual(keys, ["a", "b", "c", "d", "e", "f"]);
  t.assert.match(validateEditableDefinition({ a: { type: "textraea" } })[0].message, /unknown type "textraea"/);
  t.assert.deepStrictEqual(validateEditableDefinition({ published: { type: "datetime", step: 1 } }), []);
  t.assert.match(validateEditableDefinition({ published: { type: "datetime", step: 0 } })[0].message, /`step` is a number above 0/);
  t.assert.match(validateEditableDefinition({ published: { type: "date", default: "2026-10-08T19:13:54Z" } })[0].message, /`default` doesn’t fit/);
  t.assert.deepStrictEqual(validateEditableDefinition({ published: { type: "datetime", default: "2026-10-08T19:13:54Z" } }), []);
  // A custom type, defined by a `<template data-type>` in the page, is named with a hyphen
  t.assert.deepStrictEqual(validateEditableDefinition({ a: { type: "brand-color" } }), []);
  t.assert.deepStrictEqual(validateEditableDefinition({ a: { group: "SEO" } }), []);
  t.assert.deepStrictEqual(validateEditableDefinition({ a: { type: "post-count", valueType: "number" } }), []);
  // A `default` suits its type
  t.assert.deepStrictEqual(validateEditableDefinition({ a: { type: "nav-items", default: "" }, b: { type: "boolean", default: false }, c: { type: "post-count", valueType: "number", default: 3 }, d: { type: "list", default: [] } }), []);
  t.assert.match(validateEditableDefinition({ a: { type: "boolean", default: "no" } })[0].message, /`default` doesn’t fit its type, received "no"/);
  t.assert.match(validateEditableDefinition({ a: { type: "post-count", valueType: "number", default: "3" } })[0].message, /`default` doesn’t fit its type/);
  t.assert.match(validateEditableDefinition({ a: { valueType: "integer" } })[0].message, /`valueType` is one of text, number, boolean/);
  t.assert.match(validateEditableDefinition({ a: { group: 1 } })[0].message, /`group` is text/);
  t.assert.match(validateEditableDefinition({ a: { type: "brand_color" } })[0].message, /custom type named with a hyphen/);
  // `source`: the property a computed value is edited as
  t.assert.deepStrictEqual(validateEditableDefinition({ title: { source: "title" } }), []);
  t.assert.match(validateEditableDefinition({ title: { source: "" } })[0].message, /`source` is a property name/);
  t.assert.match(validateEditableDefinition({ title: { source: 3 } })[0].message, /`source` is a property name/);
  // `choices`: a `list`’s only items
  t.assert.deepStrictEqual(validateEditableDefinition({ categories: { type: "list", choices: ["icons", "news"], default: ["news"] } }), []);
  t.assert.match(validateEditableDefinition({ categories: { type: "list", choices: 3 } })[0].message, /`choices` is a list of text values/);
  t.assert.match(validateEditableDefinition({ categories: { type: "list", choices: [1] } })[0].message, /`choices` is a list of text values/);
  t.assert.deepStrictEqual(validateEditableDefinition({ author: { choices: "authorsById", choiceLabel: "name" }, size: { choices: { s: "Small" } } }), []);
  t.assert.match(validateEditableDefinition({ size: { choices: { s: 1 } } })[0].message, /`choices` is a list of text values/);
  t.assert.match(validateEditableDefinition({ bio: { type: "textarea", choices: ["a"] } })[0].message, /`choices` is for a `text` or `list`/);
  t.assert.strictEqual(validateEditableDefinition(["title", 3]).length, 1);
  t.assert.strictEqual(validateEditableDefinition("title").length, 1);
});

test("Finds the `$editable` entry covering a property: its own, or its nearest parent’s", (t) => {
  let editable = { metadata: {}, "metadata.title": { maxLength: 5 } };
  t.assert.deepStrictEqual(findEditableEntry(editable, "metadata.title"), { key: "metadata.title", options: { maxLength: 5 }, exact: true });
  t.assert.deepStrictEqual(findEditableEntry(editable, "metadata.description"), { key: "metadata", options: {}, exact: false });
  t.assert.deepStrictEqual(findEditableEntry({ tags: {} }, "tags[1]"), { key: "tags", options: {}, exact: true });
  t.assert.strictEqual(findEditableEntry(editable, "title"), undefined);
  t.assert.strictEqual(findEditableEntry(null, "title"), undefined);
});

test("A build reports each page’s `$editable` and data files in `buildawesome.editable`", async (t) => {
  let { default: Eleventy } = await import("../src/Core.js");
  let reported;
  let elev = new Eleventy("test/stubs-editable", undefined, {
    config($config) {
      $config.addExperimentalBehavior("INTERNAL_DATA_LOCATION_MAPPING");
      $config.on("buildawesome.editable", ({ urlToEditable }) => (reported = urlToEditable));
    },
  });
  elev.setIsVerbose(false);
  let warnings = [];
  elev.logger.warn = (message) => warnings.push(message);
  await elev.toJSON();

  let page = reported["/posts/a/"];
  t.assert.strictEqual(page.inputPath, "test/stubs-editable/posts/a.md");
  t.assert.deepStrictEqual(page.editable, { title: { type: "text" }, tags: { type: "list", colour: "red" }, draft: {} });
  t.assert.deepStrictEqual(page.tags, ["posts", "mine"]);
  // Most specific first
  t.assert.ok(page.dataFiles.indexOf("test/stubs-editable/posts/a.json") < page.dataFiles.indexOf("test/stubs-editable/posts/posts.11tydata.json"));
  t.assert.ok(warnings.some((message) => /unknown option `colour`/.test(message)));
});
