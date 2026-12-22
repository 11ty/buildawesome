import test from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import Serve from "../src/Serve.js";
import Core from "../src/Core.js";
import TemplateConfig from "../src/TemplateConfig.js";
import ConsoleLogger from "../src/Util/ConsoleLogger.js";
import { deleteDirectory } from "./_testHelpers.js";

async function getServerInstance(eleventyConfig) {
  let es = new Serve();
  if (!eleventyConfig) {
    eleventyConfig = new TemplateConfig();
    await eleventyConfig.init();
  }

  es.eleventyConfig = eleventyConfig;
  es.logger = new ConsoleLogger();

  await es.init();

  delete es.options.logger;
  delete es.options.module;

  return es;
}

test("Constructor", async (t) => {
  let es = await getServerInstance();
  t.assert.strictEqual(es.options.pathPrefix, "/");
});

test("Get Options", async (t) => {
  let es = await getServerInstance();
  es.setOutputDir("_site");

  t.assert.deepStrictEqual(es.options, {
    pathPrefix: "/",
    port: 8080,
  });
});

test("Get Options (with a pathPrefix)", async (t) => {
  let eleventyConfig = new TemplateConfig();
  await eleventyConfig.init({ pathPrefix: "/web/" });

  let es = await getServerInstance(eleventyConfig);
  es.setOutputDir("_site");

  t.assert.deepStrictEqual(es.options, {
    pathPrefix: "/web/",
    port: 8080,
  });
});

test("Get Options (override in config)", async (t) => {
  let es = await getServerInstance();
  es.setOutputDir("_site");

  t.assert.deepStrictEqual(es.options, {
    pathPrefix: "/",
    port: 8080,
  });
});

test("Server module passed directly as a class", async (t) => {
  class CustomServer {
    static getServer() {
      return new CustomServer();
    }
  }

  let eleventyConfig = new TemplateConfig();
  eleventyConfig.userConfig.setServerOptions({ module: CustomServer, port: 8081 });
  await eleventyConfig.init();

  let es = new Serve();
  es.eleventyConfig = eleventyConfig;
  es.logger = new ConsoleLogger();
  await es.init();

  t.assert.strictEqual(es.options.module, CustomServer);
  t.assert.strictEqual(await es.getServerModule(es.options.module), CustomServer);
  t.assert.strictEqual(es.hasOptionsChanged(), false);
});

test("Restart re-runs the setup callback and keeps its options", async (t) => {
  let setupCalls = 0;
  let servers = [];
  class CustomServer {
    static getServer(name, dir, options) {
      let server = new CustomServer();
      server.middleware = options.middleware;
      servers.push(server);
      return server;
    }
    serve(port) {
      this.port = port;
    }
    close() {
      this.closed = true;
    }
  }

  let serverOptions = {
    module: CustomServer,
    port: 8081,
    setup: async () => ({ middleware: [`sentinel-${++setupCalls}`] }),
  };

  let es = new Serve();
  es.eleventyConfig = { userConfig: {}, getConfig: () => ({ pathPrefix: "/", serverOptions }) };
  es.logger = new ConsoleLogger();

  await es.init();
  t.assert.deepStrictEqual(es.options.middleware, ["sentinel-1"]);

  await es.serve();
  t.assert.strictEqual(setupCalls, 1);

  serverOptions = { ...serverOptions, port: 8082 };
  await es.reload();

  t.assert.strictEqual(setupCalls, 2);
  t.assert.deepStrictEqual(es.options.middleware, ["sentinel-2"]);
  t.assert.strictEqual(es.hasOptionsChanged(), false);
  t.assert.deepStrictEqual(
    servers.map(({ middleware, port, closed }) => ({ middleware, port, closed })),
    [
      { middleware: ["sentinel-1"], port: 8081, closed: true },
      { middleware: ["sentinel-2"], port: 8082, closed: undefined },
    ],
  );
});

test("A setup callback error during restart keeps the previous server and retries on the next reload", async (t) => {
  let servers = [];
  let serverOptions = {
    module: {
      getServer(name, dir, { middleware }) {
        let server = { middleware, serve() {}, close: () => (server.closed = true) };
        servers.push(server);
        return server;
      },
    },
    setup: async () => ({ middleware: ["first"] }),
  };

  let errors = [];
  let es = new Serve();
  es.eleventyConfig = { userConfig: {}, getConfig: () => ({ pathPrefix: "/", serverOptions }) };
  es.logger = { error: (message) => errors.push(message) };
  await es.serve();

  let broken = true;
  serverOptions = {
    ...serverOptions,
    setup: async () => {
      if (broken) {
        throw new Error("Broken setup");
      }
      return { middleware: ["second"] };
    },
  };

  await t.assert.rejects(() => es.reload(), { message: "Broken setup" });
  t.assert.strictEqual(es.server, servers[0]);
  t.assert.strictEqual(servers[0].closed, undefined);
  t.assert.strictEqual(errors.length, 1);
  t.assert.match(errors[0], /Broken setup/);

  broken = false;
  await es.reload();
  t.assert.strictEqual(servers[0].closed, true);
  t.assert.strictEqual(servers.length, 2);
  t.assert.strictEqual(es.server, servers[1]);
  t.assert.deepStrictEqual(servers[1].middleware, ["second"]);
});

function getSetupCloseServe(getSetupResult) {
  let calls = [];
  let errors = [];
  let serverOptions = [];
  let setups = 0;
  let config = {
    pathPrefix: "/",
    serverOptions: {
      module: {
        getServer(name, dir, options) {
          calls.push(`start ${options.middleware}`);
          serverOptions.push(options);
          return {
            serve() {},
            ready() {},
            close: () => calls.push(`stop ${options.middleware}`),
          };
        },
      },
      setup: async () => {
        let id = ++setups;
        calls.push(`setup ${id}`);
        return getSetupResult?.(id) ?? { middleware: [id], close: async () => calls.push(`close ${id}`) };
      },
    },
  };
  let es = new Serve();
  es.eleventyConfig = { userConfig: {}, getConfig: () => config };
  es.logger = { error: (message) => errors.push(message) };

  return { es, calls, errors, config, serverOptions };
}

test("Setup callback `close` runs once when the server closes, and is not a server option", async (t) => {
  let { es, calls, serverOptions } = getSetupCloseServe();
  await es.serve();
  t.assert.strictEqual("close" in serverOptions[0], false);

  await es.close();
  await es.close();
  t.assert.deepStrictEqual(calls, ["setup 1", "start 1", "stop 1", "close 1"]);

  // A closed instance can’t be reused
  await es.serve();
  t.assert.deepStrictEqual(calls.slice(4), ["setup 2", "start 2"]);
});

test("Setup callback `close` runs without a server instance", async (t) => {
  let { es, calls } = getSetupCloseServe();
  await es.init();
  await es.close();
  t.assert.deepStrictEqual(calls, ["setup 1", "close 1"]);
});

test("Restart calls the previous setup `close` only", async (t) => {
  let { es, calls, config } = getSetupCloseServe();
  await es.serve();
  await es.restart();
  t.assert.deepStrictEqual(calls, ["setup 1", "start 1", "setup 2", "stop 1", "close 1", "start 2"]);

  // `setup` was removed from the configuration
  let { setup, ...serverOptions } = config.serverOptions;
  config.serverOptions = serverOptions;
  await es.reload();
  await es.close();
  t.assert.deepStrictEqual(calls.slice(6), ["stop 2", "close 2", "start undefined", "stop undefined"]);
});

test("A setup error during restart keeps the previous `close` for later", async (t) => {
  let { es, calls } = getSetupCloseServe((id) => {
    if (id === 2) {
      throw new Error("Broken setup");
    }
  });
  await es.serve();
  await t.assert.rejects(() => es.restart(), { message: "Broken setup" });
  t.assert.deepStrictEqual(calls, ["setup 1", "start 1", "setup 2"]);

  await es.close();
  t.assert.deepStrictEqual(calls.slice(3), ["stop 1", "close 1"]);
});

test("Setup callback `close` runs when the server fails to start", async (t) => {
  let { es, calls, config } = getSetupCloseServe();
  config.serverOptions.ready = () => {
    throw new Error("Broken ready");
  };
  await t.assert.rejects(() => es.serve(), { message: "Broken ready" });
  t.assert.deepStrictEqual(calls, ["setup 1", "start 1", "stop 1", "close 1"]);
});

test("An error in the setup callback `close` is logged and does not stop a restart", async (t) => {
  let { es, calls, errors } = getSetupCloseServe((id) => ({
    middleware: [id],
    close() {
      throw new Error("Broken close");
    },
  }));
  await es.serve();
  await es.restart();
  t.assert.deepStrictEqual(calls, ["setup 1", "start 1", "setup 2", "stop 1", "start 2"]);
  t.assert.strictEqual(errors.length, 1);
  t.assert.match(errors[0], /Broken close/);
});

test("Server module passed directly without `getServer` falls back to the default server", async (t) => {
  let es = new Serve();
  let errors = [];
  es.logger = { error: (message) => errors.push(message) };

  let module = await es.getServerModule({ serve() {} });

  t.assert.strictEqual(module, await Serve.getDevServer());
  t.assert.strictEqual(errors.length, 1);
  t.assert.match(errors[0], /requires a `getServer` static method/);
});

test("Sanity test that default output is set correctly", async (t) => {
  let es = await getServerInstance();
  es.setOutputDir("_site");
  await es.initServerInstance();

  t.assert.strictEqual(es.server.dir, "_site");
});

// This assert should work once updating the output dir of the server works.
test("Custom output dir is set correctly", async (t) => {
  let es = await getServerInstance();
  es.setOutputDir("x");
  await es.initServerInstance();

  t.assert.strictEqual(es.outputDir, "x");

  t.assert.strictEqual(es.server.dir, "x");
});

test("Incremental passthrough builds merge into existing dev server entries", async (t) => {
  let outputDir = path.join(mkdtempSync(path.join(tmpdir(), "serve-incremental-")), "_site");
  let core = new Core("test/stubs/template-passthrough", outputDir, {
    runMode: "serve",
    quietMode: true,
    configPath: false,
    config(eleventyConfig) {
      eleventyConfig.setServerPassthroughCopyBehavior("passthrough");
      eleventyConfig.addPassthroughCopy({ "test/stubs/template-passthrough/static": "static" });
      eleventyConfig.addPassthroughCopy({ "test/stubs/template-passthrough/img.jpg": "img.jpg" });
    },
  });
  core.disableLogger();
  await core.init();

  let entries;
  core.eleventyServe._server = {
    setPassthroughCopies(e) {
      entries = e;
    },
  };

  await core.write();
  t.assert.deepStrictEqual(entries.map(({ url }) => url).sort(), ["/img.jpg", "/static"]);

  core.setIncrementalFile("./test/stubs/template-passthrough/img.jpg");
  await core.write();
  t.assert.deepStrictEqual(entries.map(({ url }) => url).sort(), ["/img.jpg", "/static"]);
});

test("Emulated passthrough entries reach the dev server before templates finish rendering", async (t) => {
  let outputDir = path.join(mkdtempSync(path.join(tmpdir(), "serve-early-")), "_site");
  let entries;
  let entriesDuringRender;
  let core = new Core("test/stubs/template-passthrough", outputDir, {
    runMode: "serve",
    quietMode: true,
    configPath: false,
    config(eleventyConfig) {
      eleventyConfig.setServerPassthroughCopyBehavior("passthrough");
      eleventyConfig.addPassthroughCopy({ "test/stubs/template-passthrough/static": "static" });
      eleventyConfig.addTemplate("index.html", "Hello");
      eleventyConfig.addTransform("wait-for-entries", async (content) => {
        for (let j = 0; j < 50 && !entries; j++) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        entriesDuringRender ??= entries;
        return content;
      });
    },
  });
  core.disableLogger();
  await core.init();

  core.eleventyServe._server = {
    setPassthroughCopies(e) {
      entries = e;
    },
  };

  await core.write();
  t.assert.deepStrictEqual(entriesDuringRender?.map(({ url }) => url), ["/static"]);
});

test("Emulated passthrough copy files added or deleted after the build update the dev server (#3007)", async (t) => {
  let inputDir = "test/_generated/3007";
  deleteDirectory(inputDir);
  mkdirSync(inputDir, { recursive: true });
  t.after(() => deleteDirectory(inputDir));

  let core = new Core(inputDir, mkdtempSync(path.join(tmpdir(), "serve-3007-")), {
    runMode: "serve",
    quietMode: true,
    configPath: false,
    config(eleventyConfig) {
      eleventyConfig.setServerPassthroughCopyBehavior("passthrough");
      eleventyConfig.addPassthroughCopy({ "test/_generated/3007/_tmp/styles.css": "assets/styles.css" });
      eleventyConfig.addTemplate("index.html", "Hello");
    },
  });
  core.disableLogger();
  await core.init();
  await core.write();

  // Events are emitted manually below
  core.eleventyServe.resetConfig();
  await core.eleventyServe.initServerInstance();
  let watcher = core.eleventyServe.options.chokidar;
  t.after(() => watcher.close());

  let entries;
  core.eleventyServe._server.setPassthroughCopies = (e) => {
    entries = e;
  };

  mkdirSync(`${inputDir}/_tmp`);
  writeFileSync(`${inputDir}/_tmp/styles.css`, "body {}");
  watcher.emit("add", `${inputDir}/_tmp/styles.css`);
  await new Promise((resolve) => setTimeout(resolve, 50));

  t.assert.deepStrictEqual(entries?.map(({ url, inputPath }) => [url, inputPath]), [["/assets/styles.css", "./test/_generated/3007/_tmp/styles.css"]]);

  watcher.emit("unlink", `${inputDir}/_tmp/styles.css`);
  t.assert.deepStrictEqual(entries, []);
});

test("sendBuildStart is a no-op without a server or when the server doesn’t implement it", async (t) => {
  let es = new Serve();
  await t.assert.doesNotReject(() => es.sendBuildStart());

  es._server = {};
  await t.assert.doesNotReject(() => es.sendBuildStart());

  let calls = 0;
  es._server = {
    sendBuildStart() {
      calls++;
    },
  };
  await es.sendBuildStart();
  t.assert.strictEqual(calls, 1);
});

async function getWatchCore(configCallback) {
  let core = new Core(mkdtempSync(path.join(tmpdir(), "eleventy-input-")), mkdtempSync(path.join(tmpdir(), "eleventy-output-")), {
    runMode: "serve",
    quietMode: true,
    configPath: false,
    config: configCallback,
  });
  core.disableLogger();
  await core.init();

  let calls = [];
  core.eleventyServe._server = {
    sendBuildStart() {
      calls.push("sendBuildStart");
    },
    reload() {
      calls.push("reload");
    },
    sendError() {
      calls.push("sendError");
    },
  };
  // Skip chokidar and the options-changed restart (`serve()` was never called)
  core.startWatch = async () => {};
  core.eleventyServe.hasOptionsChanged = () => false;

  return { core, calls };
}

test("Initial watch build signals build start, then reloads", async (t) => {
  let { core, calls } = await getWatchCore((eleventyConfig) => {
    eleventyConfig.addTemplate("index.html", "Hello");
  });

  await core.watch();
  t.assert.deepStrictEqual(calls, ["sendBuildStart", "reload"]);
});

test("Failed initial watch build sends an error and still starts the watcher", async (t) => {
  let { core, calls } = await getWatchCore((eleventyConfig) => {
    eleventyConfig.addTemplate("index.html", "Hello");
    eleventyConfig.addTransform("fail", () => {
      throw new Error("Broken");
    });
  });
  core.startWatch = async () => {
    calls.push("startWatch");
  };

  let exitCode = process.exitCode;
  await core.watch();
  process.exitCode = exitCode;

  t.assert.deepStrictEqual(calls, ["sendBuildStart", "sendError", "startWatch"]);
});
