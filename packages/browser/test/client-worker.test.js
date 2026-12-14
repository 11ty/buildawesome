import { assert, test } from "vitest";

test("Renders in a Web Worker (no `window`)", async () => {
	let worker = new Worker(new URL("./worker/render.js", import.meta.url), { type: "module" });
	let content = await new Promise((resolve, reject) => {
		worker.onmessage = (event) => resolve(event.data);
		worker.onerror = (event) => reject(new Error(event.message));
	});
	worker.terminate();

	assert.strictEqual(content.trim(), `<h1>Worker</h1>`);
});
