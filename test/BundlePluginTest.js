import test from "node:test";
import Eleventy from "../src/Core.js";

test("addBundle", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addPlugin(() => {
        $config.addBundle("css");
      });
      $config.addTemplate("index.njk", "{% css %}/* Hi */{% endcss %}<style>{% getBundle 'css' %}</style>");
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, `<style>/* Hi */</style>`);
});

test("addBundle (empty css)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addPlugin(() => {
        $config.addBundle("css");
      });

      $config.addTemplate("index.njk", "Hi<style>{% getBundle 'css' %}</style>");
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, `Hi`);
});

test("addBundle (empty js)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addPlugin(() => {
        $config.addBundle("js");
      });

      $config.addTemplate("index.njk", "Hi<script>{% getBundle 'js' %}</script>");
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, `Hi`);
});

test("Empty script node is removed (not using bundle)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addPlugin(() => {
        $config.addBundle("js");
      });

      $config.addTemplate("index.njk", "Hi<script></script>");
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, `Hi`);
});


test("Empty style node is removed (not using bundle)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addPlugin(() => {
        $config.addBundle("css");
      });

      $config.addTemplate("index.njk", "Hi<style></style>");
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, `Hi`);
});

test("Empty link node is removed (not using bundle)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addPlugin(() => {
        $config.addBundle("css");
      });

      $config.addTemplate("index.njk", "Hi<link rel='stylesheet' href=''>");
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, `Hi`);
});

test("Empty link node is removed (no href attribute at all, not using bundle)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addPlugin(() => {
        $config.addBundle("css");
      });

      $config.addTemplate("index.njk", "Hi<link rel='stylesheet'>");
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, `Hi`);
});

test("Empty link node is kept (no rel attribute, not using bundle)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addPlugin(() => {
        $config.addBundle("css");
      });

      $config.addTemplate("index.njk", "Hi<link>");
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, `Hi<link>`);
});

// Not yet fixed upstream
test.skip("Pagination bundles, https://github.com/11ty/eleventy-plugin-bundle/issues/37", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addPlugin(() => {
        $config.addBundle("blarg");
      });

      $config.addTemplate("paged.njk", `---
pagination:
  data: collections.all
  size: 2
  alias: posts
layout: "layout.njk"
---
Paged{% blarg %}<!-- via paged.njk -->{% endblarg %}{% for post in posts %}<code>{{ post.url }}</code>{% endfor %}`);

      $config.addTemplate("index.njk", "Index{% blarg %}<!-- via index.njk -->{% endblarg %}", { layout: "layout.njk" });
      $config.addTemplate("_includes/layout.njk", `{{ content | safe }}{% getBundle "blarg" %}`);
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 2);
  t.assert.strictEqual(results[0].inputPath, `./test/stubs-virtual/paged.njk`);
  t.assert.strictEqual(results[0].content, `Paged<code>/</code><!-- via paged.njk -->
<!-- via index.njk -->`);

  t.assert.strictEqual(results[1].inputPath, `./test/stubs-virtual/index.njk`);
  t.assert.strictEqual(results[1].content, `Index<!-- via index.njk -->`);
});

test("Pagination bundles plucked, https://github.com/11ty/eleventy-plugin-bundle/issues/37", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual/", undefined, {
    config: $config => {
      $config.addPlugin(() => {
        $config.addBundle("css", {
          bundleHtmlContentFromSelector: "style",
        });
      });

      $config.addTemplate("paged.njk", `---
pagination:
  data: collections.all
  size: 2
  alias: posts
layout: "layout.njk"
---
Paged<style>* { color: blue }</style>{% for post in posts %}{{ post.content | safe }}{% endfor %}`);

      $config.addTemplate("index.njk", "Index<style>* { color: red }</style>", { layout: "layout.njk" });
      $config.addTemplate("_includes/layout.njk", `{{ content | safe }}<style>{% getBundle "css" %}</style>`);
    }
  });

  let results = await elev.toJSON();
  t.assert.strictEqual(results.length, 2);
  t.assert.strictEqual(results[0].inputPath, `./test/stubs-virtual/paged.njk`);
  t.assert.strictEqual(results[0].content, `PagedIndex<style>* { color: blue }
* { color: red }</style>`);

  t.assert.strictEqual(results[1].inputPath, `./test/stubs-virtual/index.njk`);
  t.assert.strictEqual(results[1].content, `Index<style>* { color: red }</style>`);
});

// Virtual template content has the same shape as an imported module
let bundleExportTemplates = {
  function: { default: () => "fn" },
  class: { default: class { render() { return "class"; } } },
  object: { default: { render: () => "object" } },
  named: { render: () => "named" },
};

for (let extension of ["11ty.js", "server.js"]) {
  for (let [type, content] of Object.entries(bundleExportTemplates)) {
    test(`Bundle exports work with a ${type} export in ${extension}`, async (t) => {
      let elev = new Eleventy("./test/stubs-virtual-nowrite/", "", {
        config($config) {
          $config.addPlugin(() => {
            $config.addBundle("css");
            $config.addBundle("custom", { bundleExportKey: "custom" });
          });
          $config.addTemplate("_includes/layout.njk", `{{ content | safe }}:{% getBundle "css" %}:{% getBundle "custom" %}`);
          $config.addTemplate(`index.${extension}`, {
            ...content,
            data: { layout: "layout.njk", items: [1, 2], pagination: { data: "items", size: 1 } },
            bundle: { css: "/* css */" },
            custom: "/* custom */",
          });
        }
      });
      elev.disableLogger();

      let results = await elev.toJSON();
      let expected = `${type === "function" ? "fn" : type}:/* css */:/* custom */`;
      t.assert.deepStrictEqual(results.map(({ content }) => content), [expected, expected]);
    });
  }
}
