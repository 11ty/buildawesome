import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { format, resolveConfig } from "prettier";

const root = path.join(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const lcov = readFileSync(path.join(root, "docs/coverage/lcov.info"), "utf8");

const KEYS = ["LF", "LH", "FNF", "FNH", "BRF", "BRH"];

let files = [];
let current;
for (let line of lcov.split("\n")) {
	let [key, value] = line.split(/:(.*)/);
	if (key === "SF") {
		current = { file: value, LF: 0, LH: 0, FNF: 0, FNH: 0, BRF: 0, BRH: 0 };
		files.push(current);
	} else if (current && KEYS.includes(key)) {
		current[key] = Number(value);
	}
}

let total = { file: "total", LF: 0, LH: 0, FNF: 0, FNH: 0, BRF: 0, BRH: 0 };
for (let entry of files) {
	for (let key of KEYS) {
		total[key] += entry[key];
	}
}

function pct(hit, found) {
	return found === 0 ? 100 : Math.round((hit / found) * 10000) / 100;
}

// Match c8: group by directory, then by file name, in code point order.
function compare(a, b) {
	return a < b ? -1 : a > b ? 1 : 0;
}
files.sort(
	(a, b) =>
		compare(path.dirname(a.file), path.dirname(b.file)) ||
		compare(path.basename(a.file), path.basename(b.file)),
);

let rows = [total, ...files].map(({ file, LF, LH, FNF, FNH, BRF, BRH }) => {
	// Temporary: statements mirror lines (V8 has no statement data), kept for diff parity with c8 reports.
	let name = path.isAbsolute(file) ? path.relative(root, file) : file;
	return `| \`${name}\` | ${pct(LH, LF)}% | ${pct(LH, LF)}% | ${pct(FNH, FNF)}% | ${pct(BRH, BRF)}% |`;
});

const outputPath = path.join(root, "docs/coverage.md");
const markdown = `# Code Coverage for Build Awesome v${pkg.version}

| Filename | % Lines | % Statements | % Functions | % Branches |
| --- | --- | --- | --- | --- |
${rows.join("\n")}
`;

writeFileSync(
	outputPath,
	await format(markdown, { ...(await resolveConfig(outputPath)), filepath: outputPath }),
);
