import test from "node:test";
import fs from "node:fs";
import path from "node:path";

import Eleventy from "../src/Core.js";

const DIR = "test/_generated/issue-4482";

test.after(() => {
  fs.rmSync(DIR, { recursive: true, force: true });
});

// The `.eleventyignore` line lists `assets/` before `buildawesome.before` creates `assets/css/`.
test("Passthrough copy finds a directory created in `buildawesome.before`, #4482", async (t) => {
  fs.rmSync(DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(DIR, "src/_includes/assets"), { recursive: true });
  fs.writeFileSync(path.join(DIR, "src/index.html"), "<p>index</p>");
  fs.writeFileSync(path.join(DIR, "src/.eleventyignore"), "_includes/assets/other\n");

  let outputDir = `${DIR}/_site`;
  let elev = new Eleventy(`${DIR}/src`, outputDir, {
    config($config) {
      $config.on("buildawesome.before", () => {
        fs.mkdirSync(`${DIR}/src/_includes/assets/css`, { recursive: true });
        fs.writeFileSync(`${DIR}/src/_includes/assets/css/style.css`, "body {}");
      });
      $config.addPassthroughCopy({ [`${DIR}/src/_includes/assets/css/`]: "/assets/css/" });
    },
  });
  elev.disableLogger();
  await elev.write();

  t.assert.strictEqual(fs.existsSync(path.join(outputDir, "assets/css/style.css")), true);
});

// The first build lists `static/` before `eleventy.after` creates `static/gen/`.
test("Passthrough copy finds a directory created in `buildawesome.after` on the next build, #4482", async (t) => {
  let dir = `${DIR}/after`;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "static"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src/index.html"), "<p>index</p>");
  fs.writeFileSync(path.join(dir, "static/keep.txt"), "keep");

  let outputDir = `${dir}/_site`;
  let elev = new Eleventy(`${dir}/src`, outputDir, {
    config($config) {
      $config.addPassthroughCopy({ [`${dir}/static/gen/`]: "/gen/" });
      $config.on("buildawesome.after", () => {
        fs.mkdirSync(`${dir}/static/gen`, { recursive: true });
        fs.writeFileSync(`${dir}/static/gen/a.txt`, "a");
      });
    },
  });
  elev.disableLogger();
  await elev.write();
  await elev.write();

  t.assert.strictEqual(fs.existsSync(path.join(outputDir, "gen/a.txt")), true);
});
