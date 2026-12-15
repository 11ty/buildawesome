import test from "node:test";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { spawnAsync } from "../src/Util/spawn.js";

const SCRIPT = `import { getCreatedTimestamp, getUpdatedTimestamp } from "./src/Util/Git.js";
await Promise.all([getCreatedTimestamp("./package.json"), getUpdatedTimestamp("./package.json"), getUpdatedTimestamp("./README.md")]);`;

// `DEBUG` is read at startup, so this needs its own process.
async function getShallowMessageCount(env) {
  let { stderr } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", SCRIPT], {
    env: { ...process.env, ...env },
  });
  return stderr.split("is a shallow clone").length - 1;
}

// Git reads shallow commits from this file, so the repository itself is unchanged.
async function createShallowFile(t) {
  let dir = mkdtempSync(join(tmpdir(), "11ty-shallow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let shallowFile = join(dir, "shallow");
  writeFileSync(shallowFile, await spawnAsync("git", ["rev-parse", "HEAD"]));
  return shallowFile;
}

test("git dates log one debug message in a shallow clone", async (t) => {
  let GIT_SHALLOW_FILE = await createShallowFile(t);
  t.assert.strictEqual(await getShallowMessageCount({ GIT_SHALLOW_FILE, DEBUG: "Eleventy:Git" }), 1);
});

test("git dates log nothing in a shallow clone without DEBUG", async (t) => {
  let GIT_SHALLOW_FILE = await createShallowFile(t);
  t.assert.strictEqual(await getShallowMessageCount({ GIT_SHALLOW_FILE, DEBUG: "" }), 0);
});

test("git dates log nothing with the full history", async (t) => {
  if ((await spawnAsync("git", ["rev-parse", "--is-shallow-repository"])).trim() === "true") {
    t.skip("Requires the full history");
    return;
  }
  t.assert.strictEqual(await getShallowMessageCount({ DEBUG: "Eleventy:Git" }), 0);
});

test("git dates log one debug total for parallel lookups", async (t) => {
  let { stderr } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", SCRIPT], {
    env: { ...process.env, DEBUG: "Eleventy:Benchmark*" },
  });
  t.assert.match(stderr, /git Created: 1× in \d+ms/);
  t.assert.match(stderr, /git Last Modified \(one process per file, not batched\): 2× in \d+ms/);
});
