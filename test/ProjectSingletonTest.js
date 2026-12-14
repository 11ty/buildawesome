import test from "node:test";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { ProjectSingleton } from "../src/Util/ProjectSingleton.js";

const DIR = "test/_generated/project-singleton";

test("A second process gets the first process’s info", async (t) => {
  let key = `project-singleton-test-${process.pid}-a`;
  let first = new ProjectSingleton(key, DIR);
  t.assert.strictEqual(await first.open({ pid: 1, runMode: "serve" }), undefined);

  let second = new ProjectSingleton(key, DIR);
  t.assert.deepStrictEqual(await second.open({ pid: 2, runMode: "build" }), { pid: 1, runMode: "serve" });

  await first.close();
  let third = new ProjectSingleton(key, DIR);
  t.assert.strictEqual(await third.open({ pid: 3, runMode: "watch" }), undefined);
  await third.close();
});

test("A socket file left by a killed process is replaced", { skip: process.platform !== "darwin" }, async (t) => {
  let key = `project-singleton-test-${process.pid}-b`;
  let socketPath = ProjectSingleton.getSocketPath(key, DIR);
  fs.mkdirSync(DIR, { recursive: true });
  let child = spawn(process.execPath, [
    "-e",
    `require("node:net").createServer().listen(${JSON.stringify(socketPath)}, () => console.log("ready"))`,
  ]);
  await new Promise((resolve) => child.stdout.once("data", resolve));
  child.kill("SIGKILL");
  await new Promise((resolve) => child.once("exit", resolve));
  t.assert.strictEqual(fs.existsSync(socketPath), true);

  let socket = new ProjectSingleton(key, DIR);
  t.assert.strictEqual(await socket.open({ pid: 1, runMode: "serve" }), undefined);
  await socket.close();
});
