import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { TemplatePath } from "@11ty/eleventy-utils";

// Checks each path segment against cached directory listings so results match on every OS
class ExistsCache {
	#exists = new Map();
	#dirs = new Map();
	#listings = new Map();
	#resolved = new Map();

	constructor() {
		this.lookupCount = 0;
		// Opt-in via `configureErrorReporting({ allowCaseCollisions: true })` for case-sensitive file systems
		this.allowCaseCollisions = false;
	}

	reset() {
		this.#exists = new Map();
		this.#dirs = new Map();
		this.#listings = new Map();
		this.#resolved = new Map();
	}

	get size() {
		return this.#exists.size;
	}

	// `x`, `./x` and `./x/` share one entry
	static #key(filePath) {
		let key = TemplatePath.standardizeFilePath(filePath);
		return key.length > 1 && key !== "./" ? key.replace(/\/+$/, "") : key;
	}

	has(path) {
		return this.#exists.has(ExistsCache.#key(path));
	}

	set(filePath, isExist) {
		this.#exists.set(ExistsCache.#key(filePath), Boolean(isExist));
		this.#deleteListings(filePath);
	}

	// Looked up again next time, e.g. a file added or deleted while watching
	// Ancestors too, since an added file means its folders now exist
	delete(filePath) {
		let key = ExistsCache.#key(filePath);
		for (;;) {
			this.#exists.delete(key);
			this.#dirs.delete(key);
			let parent = ExistsCache.#key(path.dirname(key));
			if (parent === key) {
				break;
			}
			key = parent;
		}
		this.#deleteListings(filePath);
	}

	// Ancestors too, since a new folder changes its parent’s listing
	#deleteListings(filePath) {
		this.#resolved.clear();
		let dir = ExistsCache.#normalizeDir(path.dirname(filePath));
		for (;;) {
			this.#listings.delete(dir);
			let parent = ExistsCache.#normalizeDir(path.dirname(dir));
			if (parent === dir) {
				break;
			}
			dir = parent;
		}
	}

	static #normalizeDir(dir) {
		if (path.isAbsolute(dir)) {
			dir = path.relative(process.cwd(), dir) || ".";
		}
		return TemplatePath.standardizeFilePath(dir).replace(/\/$/, "") || ".";
	}

	// Seeded by directory walks that already happened (e.g. tinyglobby via FileSystemSearch)
	addListing(dir, entries) {
		this.#setListing(dir, entries);
		this.#resolved.clear();
	}

	#setListing(dir, entries) {
		let listing = { names: new Set(entries), lowercase: new Map() };
		for (let entry of entries) {
			let key = entry.toLowerCase();
			listing.lowercase.set(key, [...(listing.lowercase.get(key) ?? []), entry]);
		}
		this.#listings.set(ExistsCache.#normalizeDir(dir), listing);
	}

	// `undefined` when the directory can’t be listed (missing or not a directory)
	#getListing(dir) {
		let key = ExistsCache.#normalizeDir(dir);
		if (!this.#listings.has(key)) {
			this.lookupCount++;
			try {
				this.#setListing(key, readdirSync(key));
			} catch {
				this.#listings.set(key, undefined);
			}
		}

		return this.#listings.get(key);
	}

	// Returns `filePath` with on-disk casing, or `undefined` when a segment is missing
	#walk(filePath, { caseSensitive }) {
		let { root } = path.parse(filePath);
		// Odd indexes hold the separators
		let parts = filePath.slice(root.length).split(/([\\/])/);
		let dir = root || ".";
		for (let j = 0; j < parts.length; j += 2) {
			let name = parts[j];
			if (name === "" || name === ".") {
				continue;
			}
			if (name !== "..") {
				let listing = this.#getListing(dir);
				if (!listing) {
					return;
				}
				let matches = listing.lowercase.get(name.toLowerCase());
				if (!caseSensitive && matches?.length > 1) {
					if (!this.allowCaseCollisions) {
						throw new Error(
							`File names that differ only by case can’t be used, because case-insensitive file systems (macOS, Windows) keep only one: ${matches.map((entry) => JSON.stringify(TemplatePath.join(dir, entry))).join(" and ")}. Use \`$config.configureErrorReporting({ allowCaseCollisions: true })\` to allow this on case-sensitive file systems (Linux).`,
						);
					}
					// Ambiguous without an exact match
					if (!listing.names.has(name)) {
						return;
					}
				}
				if (!listing.names.has(name)) {
					if (caseSensitive || !matches) {
						return;
					}
					name = parts[j] = matches[0];
				}
			}
			dir = path.join(dir, name);
		}

		return root + parts.join("");
	}

	// Exact casing on every OS
	exists(filePath) {
		if (!filePath) {
			return false;
		}

		let key = ExistsCache.#key(filePath);
		if (!this.#exists.has(key)) {
			// mark for next time
			this.#exists.set(key, this.#walk(filePath, { caseSensitive: true }) !== undefined);
		}

		return this.#exists.get(key);
	}

	// Returns the path with on-disk casing; throws when names differ only by case
	// Keyed by the raw path, since the result keeps the caller’s form (e.g. a leading `./`)
	resolve(filePath) {
		if (filePath) {
			if (!this.#resolved.has(filePath)) {
				this.#resolved.set(filePath, this.#walk(filePath, { caseSensitive: false }));
			}
			return this.#resolved.get(filePath);
		}
	}

	isDirectory(path) {
		if (!this.exists(path)) {
			return false;
		}

		let key = ExistsCache.#key(path);
		if (!this.#dirs.has(key)) {
			this.lookupCount++;
			// mark for next time
			this.#dirs.set(key, statSync(path).isDirectory());
		}

		return this.#dirs.get(key);
	}
}

export default ExistsCache;
