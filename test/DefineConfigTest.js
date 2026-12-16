import test from "node:test";

import { defineConfig, defineTemplate } from "../src/Core.js";

test("defineConfig returns its callback unchanged", (t) => {
	let callback = function (eleventyConfig) {};
	t.assert.strictEqual(defineConfig(callback), callback);
});

test("defineTemplate returns its template unchanged", (t) => {
  let template = { render: () => "" };
  t.assert.strictEqual(defineTemplate(template), template);
});
