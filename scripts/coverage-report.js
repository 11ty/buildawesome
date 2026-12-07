import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { format, resolveConfig } from "prettier";

const root = path.join(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const lcov = readFileSync(path.join(root, "docs/coverage/lcov.info"), "utf8");

// lcov summary fields: [found, hit] for each metric.
const METRICS = {
	lines: ["LF", "LH"],
	functions: ["FNF", "FNH"],
	branches: ["BRF", "BRH"],
};

function emptyCounts() {
	return Object.fromEntries(Object.keys(METRICS).map((metric) => [metric, { found: 0, hit: 0 }]));
}

function parseRecord(record) {
	let fields = new Map(
		record
			.split("\n")
			.filter((line) => line.includes(":"))
			.map((line) => {
				let index = line.indexOf(":");
				return [line.slice(0, index), line.slice(index + 1)];
			}),
	);

	let counts = emptyCounts();
	for (let [metric, [found, hit]] of Object.entries(METRICS)) {
		counts[metric].found = Number(fields.get(found) ?? 0);
		counts[metric].hit = Number(fields.get(hit) ?? 0);
	}

	return { file: fields.get("SF"), ...counts };
}

let files = lcov
	.split("end_of_record")
	.filter((record) => record.includes("SF:"))
	.map(parseRecord);

let total = { file: "total", ...emptyCounts() };
for (let entry of files) {
	for (let metric of Object.keys(METRICS)) {
		total[metric].found += entry[metric].found;
		total[metric].hit += entry[metric].hit;
	}
}

function pct({ found, hit }) {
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

let rows = [total, ...files].map(({ file, lines, functions, branches }) => {
	let name = path.isAbsolute(file) ? path.relative(root, file) : file;
	return `| \`${name}\` | ${pct(lines)}% | ${pct(functions)}% | ${pct(branches)}% |`;
});

const outputPath = path.join(root, "docs/coverage.md");
const markdown = `# Code Coverage for Build Awesome v${pkg.version}

| Filename | % Lines | % Functions | % Branches |
| --- | --- | --- | --- |
${rows.join("\n")}
`;

writeFileSync(
	outputPath,
	await format(markdown, { ...(await resolveConfig(outputPath)), filepath: outputPath }),
);
