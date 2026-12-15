import test, { after, before } from "node:test";
import { rmSync, writeFileSync } from "node:fs";

import { getUpdatedTimestamp } from "../src/Util/Git.js";
import { spawnAsync } from "../src/Util/spawn.js";

const BATCH_THRESHOLD = 100;
const ORIGINAL_CWD = process.cwd();
const TRACKED = "./stubs-142/index.njk";
const UNTRACKED = "./_git-batch-untracked.txt";

async function getExpectedTimestamp(filePath) {
  return parseInt(await spawnAsync("git", ["log", "-1", "--format=%at", "--", filePath]), 10) * 1000;
}

// Later requests can only succeed from the batch.
async function withoutGit(callback) {
  let { PATH } = process.env;
  process.env.PATH = "/no-such-directory-11ty";
  try {
    await callback();
  } finally {
    process.env.PATH = PATH;
  }
}

before(async () => {
  // A subdirectory, so that tracked files exist outside of the working directory.
  process.chdir("test");

  // `TRACKED` is left out so that its date is not memoized before the batch.
  let files = (await spawnAsync("git", ["ls-files", "-z"]))
    .split("\0")
    .filter((file) => file && `./${file}` !== TRACKED);
  // The extra request starts the batch.
  await Promise.all(files.slice(0, BATCH_THRESHOLD + 1).map((file) => getUpdatedTimestamp(`./${file}`)));
});

after(() => {
  rmSync(UNTRACKED, { force: true });
  process.chdir(ORIGINAL_CWD);
});

test("git Last Modified batch matches the per-file date without another process", async (t) => {
  try {
    await spawnAsync("git", ["last-modified", "--", "."]);
  } catch {
    t.skip("Requires `git last-modified` (Git 2.52+)");
    return;
  }

  let expected = await getExpectedTimestamp(TRACKED);
  t.assert.ok(expected);

  await withoutGit(async () => {
    t.assert.strictEqual(await getUpdatedTimestamp(TRACKED), expected);
  });
});

test("git Last Modified batch falls back for files outside the working directory", async (t) => {
  let expected = await getExpectedTimestamp("../package.json");
  t.assert.ok(expected);
  t.assert.strictEqual(await getUpdatedTimestamp("../package.json"), expected);
});

test("git Last Modified batch has no date for untracked files", async (t) => {
  writeFileSync(UNTRACKED, "");
  t.assert.ok(!(await getUpdatedTimestamp(UNTRACKED)));
});

test("git Last Modified batch still reports a missing git", async (t) => {
  await withoutGit(async () => {
    await t.assert.rejects(getUpdatedTimestamp("./no-such-file-11ty.txt"), { code: "ENOENT" });
  });
});
