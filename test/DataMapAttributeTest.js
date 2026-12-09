import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import Eleventy from "../src/Core.js";
import { DATA_MAP_EVENT } from "../src/Data/DataSourceLocation.js";
import { EDITING_FLAG } from "../src/Data/Editable.js";

const ROOT = "test/_generated/data-map-attribute";

test.after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function render(dir, files, transform) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "eleventy.config.js"), "export default function($config) {};");
  for (let [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  let elev = new Eleventy(dir, `${dir}/_site`, {
    configPath: `${dir}/eleventy.config.js`,
    config($config) {
      $config.addExperimentalBehavior(EDITING_FLAG);
      $config.addTransform("icons", transform);
    },
  });
  let warnings = [];
  let maps = new Map();
  elev.setIsVerbose(false);
  elev.logger.overrideLogger({ log() {}, info() {}, error() {}, warn: (message) => !message.includes("Experimental behavior") && warnings.push(message) });
  await elev.init();
  elev.eleventyConfig.userConfig.events.on(DATA_MAP_EVENT, ({ url, content }) => maps.set(url, content));
  await elev.write();
  return { warnings, maps };
}

test("A value printed into an attribute a transform parses still renders its data map", async (t) => {
  let seen = [];
  let { warnings, maps } = await render(
    `${ROOT}/class`,
    { "post.njk": `---\nicon: github\ntitle: Post\n---\n<h1>{{ title }}</h1><i class="fa-brands fa-{{ icon }}"></i>` },
    function (content) {
      seen.push(content);
      let [, name] = content.match(/class="fa-brands fa-([^"]*)"/) || [];
      if (name !== "github") {
        throw new Error(`Could not find icon: ${name}`);
      }
      return content.replace(`fa-${name}"`, `fa-${name} icon-found"`);
    },
  );

  t.assert.deepStrictEqual(warnings, []);
  t.assert.ok(seen.length >= 2);
  // Text keeps its markers, attributes don’t
  t.assert.ok(seen.some((content) => content.includes("\uFDD0")));
  t.assert.ok(seen.every((content) => !/<i [^>]*\uFDD0/.test(content)));
  let map = maps.get("/post/");
  t.assert.match(map, /<h1>\{via::[^}]*::title::4::/);
  // The transform changed the attribute, so it keeps the transform’s value, not the marker
  t.assert.match(map, /<i class="fa-brands fa-github icon-found">/);
  t.assert.doesNotMatch(map, /data-ba-via-attrs/);
});

test("An attribute a transform leaves as it was keeps its marker", async (t) => {
  let { warnings, maps } = await render(
    `${ROOT}/kept`,
    { "post.njk": `---\nicon: github\n---\n<i class='fa-brands fa-{{ icon }}' title="x"></i>` },
    (content) => content,
  );

  t.assert.deepStrictEqual(warnings, []);
  t.assert.match(maps.get("/post/"), /<i class="fa-brands fa-\{via::[^}]*::icon::6::[^"]*" title="x">/);
});
