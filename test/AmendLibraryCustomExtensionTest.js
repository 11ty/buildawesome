import test from "node:test";
import Eleventy from "../src/Core.js";

function createLibrary() {
  return {
    suffixes: [],
    render(str) {
      return str + this.suffixes.join("");
    },
  };
}

function plugin(library, extension = "fake", options = {}) {
  return function ($config) {
    $config.addTemplateFormats(extension);
    $config.addExtension(extension, {
      ...options,
      getLibrary: () => library,
      compile: (str) => () => library.render(str),
    });
  };
}

test("amendLibrary runs once for a custom extension across rebuilds", async (t) => {
  let library = createLibrary();
  let runs = 0;

  let elev = new Eleventy("test/noop", false, {
    config($config) {
      $config.addTemplate("index.fake", "Hello");
      $config.addPlugin(plugin(library));
      $config.amendLibrary("fake", (lib) => {
        runs++;
        lib.suffixes.push("!");
      });
    },
  });

  for (let j = 0; j < 3; j++) {
    let [result] = await elev.toJSON();
    t.assert.strictEqual(result.content, "Hello!");
    await elev.restart();
  }

  t.assert.strictEqual(runs, 1);
});

test("amendLibrary before addPlugin", async (t) => {
  let elev = new Eleventy("test/noop", false, {
    config($config) {
      $config.addTemplate("index.fake", "Hello");
      $config.amendLibrary("FAKE", (lib) => lib.suffixes.push("!"));
      $config.addPlugin(plugin(createLibrary()));
    },
  });

  let [result] = await elev.toJSON();
  t.assert.strictEqual(result.content, "Hello!");
});

test("amendLibrary after addPlugin", async (t) => {
  let elev = new Eleventy("test/noop", false, {
    config($config) {
      $config.addTemplate("index.fake", "Hello");
      $config.addPlugin(plugin(createLibrary()));
      $config.amendLibrary("fake", (lib) => lib.suffixes.push("!"));
    },
  });

  let [result] = await elev.toJSON();
  t.assert.strictEqual(result.content, "Hello!");
});

test("amendLibrary matches the key and the alias key", async (t) => {
  let elev = new Eleventy("test/noop", false, {
    config($config) {
      $config.addTemplate("index.alias", "Hello");
      $config.addPlugin(plugin(createLibrary(), "custom"));
      $config.addPlugin(plugin(createLibrary(), "alias", { key: "custom" }));
      $config.amendLibrary("custom", (lib) => lib.suffixes.push("1"));
      $config.amendLibrary("alias", (lib) => lib.suffixes.push("2"));
    },
  });

  let [result] = await elev.toJSON();
  t.assert.strictEqual(result.content, "Hello12");
});

test("amendLibrary without getLibrary does not run for a custom extension", async (t) => {
  let runs = 0;
  let elev = new Eleventy("test/noop", false, {
    config($config) {
      $config.addTemplate("index.fake", "Hello");
      $config.addTemplateFormats("fake");
      $config.addExtension("fake", {
        compile: (str) => () => str,
      });
      $config.amendLibrary("fake", () => runs++);
    },
  });

  let [result] = await elev.toJSON();
  t.assert.strictEqual(result.content, "Hello");
  t.assert.strictEqual(runs, 0);
});
