import test from "node:test";
import Eleventy from "../src/Core.js";

// Includes live on disk in ./test/stubs-4453/_includes/ (`{% include %}` can’t read virtual templates)
async function getContent(ext, value, config = () => {}) {
  let elev = new Eleventy("./test/stubs-4453/", undefined, {
    config: ($config) => {
      $config.addGlobalData("things", { a: "A", b: "B" });
      $config.addGlobalData("items", [{ key: "a" }, { key: "b" }]);
      config($config);
      $config.addTemplate(`index.${ext}`, "{{ value }}", {
        pagination: { data: "items", size: 1, alias: "item" },
        permalink: "p/{{ item.key }}/",
        eleventyComputed: { value },
      });
    },
  });

  let json = await elev.toJSON();
  return json.sort((a, b) => a.url.localeCompare(b.url)).map((entry) => entry.content.trim());
}

test("#4453: Liquid computed data reads the pagination alias inside brackets", async (t) => {
  t.assert.deepStrictEqual(await getContent("liquid", "{{ things[item.key] }}"), ["A", "B"]);
});

test("#4453: Liquid computed data reads the pagination alias in assign", async (t) => {
  t.assert.deepStrictEqual(await getContent("liquid", "{% assign k = item.key %}{{ things[k] }}"), ["A", "B"]);
});

test("#4453: Liquid computed data reads the pagination alias in a filter argument", async (t) => {
  let value = "{{ things | pick: item.key }}";
  t.assert.deepStrictEqual(
    await getContent("liquid", value, ($config) => $config.addFilter("pick", (obj, key) => obj[key])),
    ["A", "B"],
  );
});

test("#4453: Liquid computed data reads the pagination alias in a shortcode argument", async (t) => {
  let value = "{% upper item.key %}";
  t.assert.deepStrictEqual(
    await getContent("liquid", value, ($config) => $config.addShortcode("upper", (key) => key.toUpperCase())),
    ["A", "B"],
  );
});

test("#4453: Liquid computed data reads the pagination alias in a paired shortcode", async (t) => {
  let value = "{% wrap %}{{ item.key }}{% endwrap %}";
  t.assert.deepStrictEqual(
    await getContent("liquid", value, ($config) => $config.addPairedShortcode("wrap", (content) => `[${content}]`)),
    ["[a]", "[b]"],
  );
});

test("#4453: Liquid computed data reads the pagination alias in an include", async (t) => {
  t.assert.deepStrictEqual(await getContent("liquid", "{% include 'lookup.liquid' %}"), ["A", "B"]);
});

test("#4453: Nunjucks computed data reads the pagination alias in an include", async (t) => {
  t.assert.deepStrictEqual(await getContent("njk", "{% include 'lookup.njk' %}"), ["A", "B"]);
});

test("#4453: Computed data arrays with an include read the pagination alias", async (t) => {
  let elev = new Eleventy("./test/stubs-4453/", undefined, {
    config: ($config) => {
      $config.addGlobalData("things", { a: "A", b: "B" });
      $config.addGlobalData("items", [{ key: "a" }, { key: "b" }]);
      $config.addTemplate("index.liquid", "{{ value | join: ',' }}", {
        pagination: { data: "items", size: 1, alias: "item" },
        permalink: "p/{{ item.key }}/",
        eleventyComputed: { value: ["{{ item.key }}", "{% include 'lookup.liquid' %}"] },
      });
    },
  });

  let json = await elev.toJSON();
  t.assert.deepStrictEqual(
    json.sort((a, b) => a.url.localeCompare(b.url)).map((entry) => entry.content.trim()),
    ["a,A", "b,B"],
  );
});
