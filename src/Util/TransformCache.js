import { hash } from "node:crypto";

// Reuses the transformed output of a page whose pre-transform content is unchanged since the previous watch build.
export class TransformCache {
	#pages = new Map();
	#dataMaps = new Map();
	#urlsHash;

	getHash(content, extras) {
		return hash("sha1", `${JSON.stringify(extras)}\n${content}`);
	}

	isCacheable(outputPath, content) {
		return typeof outputPath === "string" && typeof content === "string";
	}

	#get(map, outputPath, contentHash) {
		let entry = map.get(outputPath);
		if (entry?.hash === contentHash) {
			return entry;
		}
	}

	getPage(outputPath, contentHash) {
		return this.#get(this.#pages, outputPath, contentHash);
	}

	setPage(outputPath, contentHash, content) {
		this.#pages.set(outputPath, { hash: contentHash, content });
	}

	getDataMap(outputPath, contentHash) {
		return this.#get(this.#dataMaps, outputPath, contentHash);
	}

	setDataMap(outputPath, contentHash, content) {
		this.#dataMaps.set(outputPath, { hash: contentHash, content });
	}

	// Transforms can output other pages’ URLs (e.g. `InputPathToUrlTransformPlugin`), so a changed URL resets the cache
	setUrls(inputPathToUrl) {
		let urlsHash = hash("sha1", JSON.stringify(Object.entries(inputPathToUrl).sort()));
		if (this.#urlsHash !== undefined && this.#urlsHash !== urlsHash) {
			this.reset();
		}
		this.#urlsHash = urlsHash;
	}

	get size() {
		return this.#pages.size + this.#dataMaps.size;
	}

	reset() {
		this.#pages = new Map();
		this.#dataMaps = new Map();
	}
}
