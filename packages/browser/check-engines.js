// Template engines ship as their own format bundles, so other bundles must not pull them in (#4473).
const ENGINES = {
	liquid: ["/node_modules/liquidjs/", "/src/Engines/Liquid.js"],
	md: ["/node_modules/markdown-it/", "/src/Engines/Markdown.js"],
	njk: ["/node_modules/nunjucks/", "/src/Engines/Nunjucks.js"],
};

function getEngine(input) {
	let normalized = "/" + input.replaceAll("\\", "/");
	return Object.keys(ENGINES).find((name) => ENGINES[name].some((p) => normalized.includes(p)));
}

export function assertEngines(result, outputFile, allowed = []) {
	let { inputs } = result.metafile;
	let leaks = [];
	for (let [importer, { imports }] of Object.entries(inputs)) {
		if (getEngine(importer)) {
			continue;
		}
		for (let { path } of imports) {
			let engine = getEngine(path);
			if (engine && !allowed.includes(engine)) {
				leaks.push(`${engine}: ${importer} imports ${path}`);
			}
		}
	}

	if (leaks.length > 0) {
		throw new Error(
			`${outputFile} bundles template engines it should not:\n- ${leaks.join("\n- ")}`,
		);
	}
}
