import test from "node:test";
import { readFileSync, rmSync } from "node:fs";

import TemplateRender from "../src/TemplateRender.js";
import Eleventy, { IdAttributePlugin } from "../src/Core.js";
import ExtensionMap from "../src/ExtensionMap.js";
import TemplateEngineManager from "../src/Engines/TemplateEngineManager.js";

import { getTemplateConfigInstance } from "./_testHelpers.js";

async function getNewTemplateRender(name, inputDir, extendedConfig) {
  let eleventyConfig = await getTemplateConfigInstance({
		dir: {
			input: inputDir
		}
	}, null, extendedConfig);

  eleventyConfig.setProjectUsingEsm(true);

  let tr = new TemplateRender(name, eleventyConfig);
  tr.extensionMap = new ExtensionMap(eleventyConfig);
  tr.extensionMap.engineManager = new TemplateEngineManager(eleventyConfig);
  tr.extensionMap.setFormats([]);
  await tr.init();

  return tr;
}

test("JS", async (t) => {
  t.assert.strictEqual((await getNewTemplateRender("11ty.js")).getEngineName(), "11ty.js");
  t.assert.strictEqual((await getNewTemplateRender("./test/stubs/filename.11ty.js")).getEngineName(), "11ty.js");
  t.assert.strictEqual((await getNewTemplateRender("11ty.cjs")).getEngineName(), "11ty.js");
  t.assert.strictEqual((await getNewTemplateRender("./test/stubs/filename.11ty.cjs")).getEngineName(), "11ty.js");
});

test("JS Render a string (no data)", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/string.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Bill" }), "<p>Zach</p>");
});

test("JS Render a promise (no data)", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/promise.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Bill" }), "<p>Zach</p>");
});

test("JS Render a buffer (no data)", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/buffer.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Bill" }), "<p>tést</p>");
});

test("JS Render a function", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/function.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Zach" }), "<p>Zach</p>");
  t.assert.strictEqual(await fn({ name: "Bill" }), "<p>Bill</p>");
});

test("JS Render a function (arrow syntax)", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/function-arrow.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Zach" }), "<p>Zach</p>");
  t.assert.strictEqual(await fn({ name: "Bill" }), "<p>Bill</p>");
});

test("JS Render a function, returns a Buffer", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/function-buffer.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "tést" }), "<p>tést</p>");
  t.assert.strictEqual(await fn({ name: "Zach" }), "<p>Zach</p>");
  t.assert.strictEqual(await fn({ name: "Bill" }), "<p>Bill</p>");
});

test("JS Render a function (Markdown)", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/function-markdown.11ty.cjs");
  await tr.setEngineOverride("11ty.js,md");

  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual((await fn({ name: "Zach" })).trim(), "<h1>Zach</h1>");
  t.assert.strictEqual((await fn({ name: "Bill" })).trim(), "<h1>Bill</h1>");
});

test("JS Render a function (Collections)", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/use-collection.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(
    (
      await fn({
        collections: {
          post: [
            {
              data: {
                title: "Testing",
              },
            },
            {
              data: {
                title: "Testing2",
              },
            },
          ],
        },
      })
    ).trim(),
    `<ul><li>Testing</li><li>Testing2</li></ul>`
  );
});

test("JS Render an async function", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/function-async.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Zach" }), "<p>Zach</p>");
  t.assert.strictEqual(await fn({ name: "Bill" }), "<p>Bill</p>");
});

test("JS Render with a Class", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/class.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Zach" }), "<p>ZachBillTed</p>");
  t.assert.strictEqual(await fn({ name: "Bill" }), "<p>BillBillTed</p>");
});

test("JS Render with a Class, returns a buffer", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/class-buffer.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Zách" }), "<p>ZáchBillTed</p>");
  t.assert.strictEqual(await fn({ name: "Zach" }), "<p>ZachBillTed</p>");
  t.assert.strictEqual(await fn({ name: "Bill" }), "<p>BillBillTed</p>");
});

test("JS Render with a Class, async render", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/class-async.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Zach" }), "<p>Zach</p>");
  t.assert.strictEqual(await fn({ name: "Bill" }), "<p>Bill</p>");
});

test("JS Render using Vue", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/vue.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Zach" }), "<p>Hello Zach, this is a Vue template.</p>");
  t.assert.strictEqual(await fn({ name: "Bill" }), "<p>Hello Bill, this is a Vue template.</p>");
});

test("JS Render using Vue (with a layout)", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/vue-layout.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(
    await fn({ name: "Zach" }),
    `<!doctype html>
<title>Test</title>
<p>Hello Zach, this is a Vue template.</p>`
  );
});

test("JS Render with a function", async (t) => {
  t.plan(8);

  let tr = await getNewTemplateRender("./test/stubs/function-filter.11ty.cjs", undefined, {
    javascriptFunctions: {
      upper: function (val) {
        t.assert.strictEqual(this.page.url, "/hi/");
        // sanity check to make sure data didn’t propagate
        t.assert.notStrictEqual(this.name, "Zach");
        t.assert.notStrictEqual(this.name, "Bill");
        return new String(val).toUpperCase();
      },
    },
  });

  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Zach", page: { url: "/hi/" } }), "<p>ZACHT9000</p>");
  t.assert.strictEqual(await fn({ name: "Bill", page: { url: "/hi/" } }), "<p>BILLT9000</p>");
});

test("JS Render with a function and async filter", async (t) => {
  t.plan(4);

  let tr = await getNewTemplateRender("./test/stubs/function-async-filter.11ty.cjs", undefined, {
    javascriptFunctions: {
      upper: function (val) {
        return new Promise((resolve) => {
          t.assert.strictEqual(this.page.url, "/hi/");
          resolve(new String(val).toUpperCase());
        });
      },
    },
  });

  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Zach", page: { url: "/hi/" } }), "<p>ZACH</p>");
  t.assert.strictEqual(await fn({ name: "Bill", page: { url: "/hi/" } }), "<p>BILL</p>");
});

test("JS Render with a function prototype", async (t) => {
  t.plan(4);
  let tr = await getNewTemplateRender("./test/stubs/function-prototype.11ty.cjs", undefined, {
    javascriptFunctions: {
      upper: function (val) {
        t.assert.strictEqual(this.page.url, "/hi/");
        return new String(val).toUpperCase();
      },
    },
  });

  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Zach", page: { url: "/hi/" } }), "<p>ZACHBillT9001</p>");
  t.assert.strictEqual(await fn({ name: "Bill", page: { url: "/hi/" } }), "<p>BILLBillT9001</p>");
});

test("JS Class Render with a function", async (t) => {
  t.plan(4);

  let tr = await getNewTemplateRender("./test/stubs/class-filter.11ty.cjs", undefined, {
    javascriptFunctions: {
      upper: function (val) {
        t.assert.strictEqual(this.page.url, "/hi/");
        return new String(val).toUpperCase();
      },
    },
  });

  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn({ name: "Zach", page: { url: "/hi/" } }), "<p>ZACHBillTed</p>");
  t.assert.strictEqual(await fn({ name: "Bill", page: { url: "/hi/" } }), "<p>BILLBillTed</p>");
});

test("JS Class Async Render with a function", async (t) => {
  t.plan(4);

  let tr = await getNewTemplateRender("./test/stubs/class-async-filter.11ty.cjs", undefined, {
    javascriptFunctions: {
      upper: function (val) {
        t.assert.strictEqual(this.page.url, "/hi/");
        return new String(val).toUpperCase();
      },
    },
  });

  let fn = await tr.getCompiledTemplate();
  // Overrides all names to Ted
  t.assert.strictEqual(await fn({ name: "Zach", page: { url: "/hi/" } }), "<p>ZACHBillTed</p>");
  t.assert.strictEqual(await fn({ name: "Bill", page: { url: "/hi/" } }), "<p>BILLBillTed</p>");
});

test("JS Class Async Render with a function (sync function, throws error)", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/function-throws.11ty.cjs", undefined, {
    javascriptFunctions: {
      upper: function (val) {
        throw new Error("JS Class Async Render with a function (sync function, throws error)");
      },
    },
  });

  let error;
  await t.assert.rejects(async () => {
    let fn = await tr.getCompiledTemplate();
    await fn({ name: "Zach" });
  }, (err) => {
  	error = err;
  	return true;
  });
  t.assert.strictEqual(error.message.indexOf("JS Class Async Render with a function (sync function, throws error)") >
      -1, true);
});

test("JS Class Async Render with a function (async function, throws error)", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/function-throws-async.11ty.cjs", undefined, {
    javascriptFunctions: {
      upper: async function (val) {
        throw new Error("JS Class Async Render with a function (async function, throws error)");
      },
    },
  });

  let error;
  await t.assert.rejects(async () => {
    let fn = await tr.getCompiledTemplate();
    await fn({ name: "Zach" });
  }, (err) => {
  	error = err;
  	return true;
  });
  t.assert.strictEqual(error.message.indexOf("JS Class Async Render with a function (async function, throws error)") >
      -1, true);
});

test("JS function has access to built in filters", async (t) => {
  t.plan(6);
  let tr = await getNewTemplateRender("./test/stubs/function-fns.11ty.cjs");

  let fn = await tr.getCompiledTemplate();
  await fn({ assert: t.assert, page: { url: "/hi/" } });
});

test("Class has access to built in filters", async (t) => {
  t.plan(6);
  let tr = await getNewTemplateRender("./test/stubs/class-fns.11ty.cjs");

  let fn = await tr.getCompiledTemplate();
  await fn({ assert: t.assert, page: { url: "/hi/" } });
});

test("Class has page property already and keeps it", async (t) => {
  t.plan(2);
  let tr = await getNewTemplateRender("./test/stubs/class-fns-has-page.11ty.cjs");
  let fn = await tr.getCompiledTemplate();
  await fn({ assert: t.assert, page: { url: "/hi/" } });
});

test("File has default function export and another one too, issue #3288", async (t) => {
  let tr = await getNewTemplateRender("./test/stubs/default-export-and-others.11ty.js");
  let fn = await tr.getCompiledTemplate();
  t.assert.strictEqual(await fn(), "<h1>hello</h1>")
});

test("File has default class export and another one too, issue #3359", async (t) => {
  let elev = new Eleventy("./test/stubs/default-class-export-and-others.11ty.js", "");
  let results = await elev.toJSON();

  t.assert.strictEqual(results[0].content, "<div>hello</div>")
});

test("File has default function export and another one for data too, issue #3359", async (t) => {
  let elev = new Eleventy("./test/stubs/default-function-export-and-named-data.11ty.js", "");
  let results = await elev.toJSON();

  t.assert.strictEqual(results[0].content, "<h1>Hello World</h1>")
});

test("File has default function export and another one for data too, issue #3359 (CommonJS)", async (t) => {
  let elev = new Eleventy("./test/stubs/default-function-export-and-named-data.11ty.cjs", "");
  let results = await elev.toJSON();

  t.assert.strictEqual(results[0].content, "<h1>Hello World</h1>")
});

test("Shortcodes named `render` or `data` throw for 11ty.js templates, issue #2454", async (t) => {
  for (let name of ["render", "data"]) {
    let elev = new Eleventy("./test/stubs-virtual-nowrite/", "", {
      config(eleventyConfig) {
        eleventyConfig.addTemplate("class.11ty.cjs", class Test {
          returnsBill() {
            return "Bill";
          }

          static returnsTed() {
            return "Ted";
          }

          render({ name }) {
            return `<p>${name}${this.returnsBill()}${Test.returnsTed()}</p>`;
          }
        });
        eleventyConfig.addShortcode(name, () => "from shortcode");
      }
    });
    elev.disableLogger();
    await t.assert.rejects(elev.toJSON(), (error) => {
      let messages = [];
      for (let e = error; e; e = e.cause) {
        messages.push(e.message);
      }
      return messages.some(msg => msg.includes(`named \`${name}\` conflicts`));
    });
  }
});

test("`this` is only the template itself in server.js templates", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", "", {
    config($config) {
      $config.addFilter("shout", (str) => str.toUpperCase());
      $config.addTemplate("index.server.js", class {
        #name = "private";

        shout(str) {
          return `mine:${str}`;
        }

        render() {
          return [this.#name, this.shout("a"), "page" in this, "collections" in this, "getData" in this, "slugify" in this].join();
        }
      });
    }
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].content, "private,mine:a,false,false,false,false");
});

test("`this` is undefined in server.js function templates", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", "", {
    config($config) {
      $config.addTemplate("server.server.js", function () { return typeof this; });
      $config.addTemplate("legacy.11ty.js", function () { return typeof this; });
    }
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.deepStrictEqual(Object.fromEntries(results.map(({ url, content }) => [url, content])), {
    "/server/": "undefined",
    "/legacy/": "object",
  });
});

test("Aliases use the behavior of their key (server.js or 11ty.js)", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", "", {
    config($config) {
      let render = function (data, { slugify }) {
        return `${typeof this},${typeof slugify}`;
      };
      $config.addExtension("page.js", { key: "server.js" });
      $config.addExtension("old.js", { key: "11ty.js" });
      // With its own options, so it isn’t a simple alias
      $config.addExtension("custom.js", { key: "server.js", outputFileExtension: "html" });
      $config.addTemplateFormats("page.js,old.js,custom.js");
      $config.addTemplate("a.page.js", render);
      $config.addTemplate("b.old.js", render);
      $config.addTemplate("c.custom.js", render);
    }
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.deepStrictEqual(Object.fromEntries(results.map(({ url, content }) => [url, content])), {
    "/a/": "undefined,function",
    "/b/": "object,function",
    "/c/": "undefined,function",
  });
});

for (let extension of ["server.js", "11ty.js"]) {
  test(`Filters and shortcodes are the second argument to render (${extension})`, async (t) => {
    let elev = new Eleventy("./test/stubs-virtual-nowrite/", "", {
      config($config) {
        $config.addFilter("filterUrl", function () {
          return this.page.url;
        });
        $config.addAsyncShortcode("titleShortcode", async function () {
          return this.getData().title;
        });
        // The first page finishes last
        $config.addTemplate(`_includes/layout.${extension}`, async ({ ms }, { filterUrl, titleShortcode, slugify }) => {
          await new Promise(resolve => setTimeout(resolve, ms));
          return [filterUrl(), await titleShortcode(), slugify("Hi There")].join();
        });
        $config.addTemplate("a.html", "a", { layout: `layout.${extension}`, title: "A", ms: 30 });
        $config.addTemplate("b.html", "b", { layout: `layout.${extension}`, title: "B", ms: 5 });
      }
    });
    elev.disableLogger();

    let results = await elev.toJSON();
    t.assert.deepStrictEqual(Object.fromEntries(results.map(({ url, content }) => [url, content])), {
      "/a/": "/a/,A,hi-there",
      "/b/": "/b/,B,hi-there",
    });
  });
}

test("Filters and shortcodes are the second argument to permalink and computed data functions", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", "", {
    config($config) {
      $config.addFilter("stem", function () {
        return this.page.filePathStem;
      });
      let data = {
        title: "Hi There",
        permalink: (data, { slugify, stem }) => `${stem()}/${slugify(data.title)}/`,
        eleventyComputed: {
          fn: (data, { slugify, stem }) => `${stem()}:${slugify(data.title)}`,
          nested: { fn: (data, { slugify }) => slugify(data.fn) },
          list: [(data, { slugify, stem }) => `${stem()}:${slugify(data.title)}`],
        },
      };
      $config.addTemplate("js.11ty.js", { data, render: (data) => [data.fn, data.nested.fn, data.list[0]].join() });
      $config.addTemplate("liquid.liquid", "{{ fn }},{{ nested.fn }},{{ list[0] }}", data);
    }
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.deepStrictEqual(Object.fromEntries(results.map(({ url, content }) => [url, content])), {
    "/js/hi-there/": "/js:hi-there,js-hi-there,/js:hi-there",
    "/liquid/hi-there/": "/liquid:hi-there,liquid-hi-there,/liquid:hi-there",
  });
});

test("A computed permalink function gets filters as the second argument", async (t) => {
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", "", {
    config($config) {
      $config.addTemplate("index.11ty.js", {
        data: {
          title: "Hi There",
          eleventyComputed: { permalink: (data, { slugify }) => `/${slugify(data.title)}/` },
        },
        render: () => "",
      });
    }
  });
  elev.disableLogger();

  let results = await elev.toJSON();
  t.assert.strictEqual(results[0].url, "/hi-there/");
});

for (let extension of ["11ty.js", "server.js"]) {
  for (let type of ["sync", "async"]) {
    test(`${type} render in ${extension} keeps a Buffer as binary, #3629`, async (t) => {
      let png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00]);
      let elev = new Eleventy("./test/stubs-virtual-nowrite/", "", {
        config($config) {
          let render = type === "async" ? async () => png : () => png;
          $config.addTemplate(`image.${extension}`, { data: { permalink: "/image.png" }, render });
        }
      });
      elev.disableLogger();

      let results = await elev.toJSON();
      t.assert.deepStrictEqual(results[0].content, png);
    });
  }
}

for (let type of ["sync", "async"]) {
  test(`${type} render converts a UTF-8 Buffer to a string for transforms and Markdown`, async (t) => {
    let elev = new Eleventy("./test/stubs-virtual-nowrite/", "", {
      config($config) {
        $config.addPlugin(IdAttributePlugin);
        let text = Buffer.from("\uFEFF# Héllo");
        $config.addTemplate("index.11ty.js", {
          data: { templateEngineOverride: "11ty.js,md" },
          render: type === "async" ? async () => Buffer.from("# Héllo") : () => Buffer.from("# Héllo"),
        });
        $config.addTemplate("bom.11ty.js", { data: { permalink: "/bom.txt" }, render: () => text });
      }
    });
    elev.disableLogger();

    let results = await elev.toJSON();
    t.assert.deepStrictEqual(Object.fromEntries(results.map(({ url, content }) => [url, content.trimEnd()])), {
      "/": `<h1 id="hello">Héllo</h1>`,
      "/bom.txt": "\uFEFF# Héllo",
    });
  });
}

test("render can return a Uint8Array", async (t) => {
  let output = "./test/stubs-virtual-nowrite/_site-uint8array/";
  t.after(() => rmSync(output, { recursive: true, force: true }));

  // A view with an offset, to check that only its own bytes are written
  let png = new Uint8Array([0, 0x89, 0x50, 0xff, 0]).subarray(1, 4);
  let elev = new Eleventy("./test/stubs-virtual-nowrite/", output, {
    config($config) {
      $config.addTemplate("image.11ty.js", { data: { permalink: "/image.png" }, render: () => png });
      $config.addTemplate("text.11ty.js", {
        data: { permalink: "/text.txt" },
        render: async () => new TextEncoder().encode("Héllo"),
      });
    }
  });
  elev.disableLogger();

  await elev.write();
  t.assert.deepStrictEqual(readFileSync(`${output}image.png`), Buffer.from(png));
  t.assert.strictEqual(readFileSync(`${output}text.txt`, "utf8"), "Héllo");
});
