import fs from "node:fs";
import path from "node:path";
import { hash } from "node:crypto";

import { createDebug } from "./DebugLogUtil.js";

const debug = createDebug("IncrementalState");

const FORMAT_VERSION = 1;

// Persists incremental build state between processes (cold start incremental), Issue #4475
export class IncrementalState {
	// `false` turns persistence off: the test suite does so, apart from its cold start tests
	static directory = path.join(".cache", "buildawesome");

	#filePath;

	constructor(filePath) {
		this.#filePath = filePath;
	}

	get filePath() {
		return this.#filePath;
	}

	// One file per input and output directory pair, so projects sharing a working directory don’t collide
	static getFilePath(inputDir, outputDir) {
		let id = hash("sha1", JSON.stringify([inputDir, outputDir])).slice(0, 12);
		return path.join(IncrementalState.directory, `incremental-${id}.json`);
	}

	// `previous` is reused when size and mtime match, missing files have a `null` hash
	static scanFile(filePath, previous) {
		let stat;
		try {
			stat = fs.statSync(filePath);
		} catch {
			return { hash: null };
		}

		if (!stat.isFile()) {
			return { hash: null };
		}

		if (previous?.size === stat.size && previous?.mtimeMs === stat.mtimeMs) {
			return previous;
		}

		return {
			size: stat.size,
			mtimeMs: stat.mtimeMs,
			hash: hash("sha1", fs.readFileSync(filePath)),
		};
	}

	static scan(filePaths, previous = {}) {
		let files = {};
		for (let filePath of filePaths) {
			files[filePath] = IncrementalState.scanFile(filePath, previous[filePath]);
		}
		return files;
	}

	// Added, changed or deleted between two scans
	static getChangedFiles(before = {}, after = {}) {
		let changed = [];
		for (let filePath of new Set([...Object.keys(before), ...Object.keys(after)])) {
			if ((before[filePath]?.hash ?? null) !== (after[filePath]?.hash ?? null)) {
				changed.push(filePath);
			}
		}
		return changed;
	}

	read() {
		let content;
		try {
			content = fs.readFileSync(this.#filePath, "utf8");
		} catch {
			return;
		}

		try {
			let state = JSON.parse(content);
			if (state?.version === FORMAT_VERSION) {
				return state;
			}
			debug("Ignoring state with format version %o", state?.version);
		} catch (e) {
			debug("Ignoring unreadable state: %o", e);
		}
	}

	write(state) {
		fs.mkdirSync(path.dirname(this.#filePath), { recursive: true });

		// Renamed into place so an interrupted write never leaves a partial file
		let tmpPath = `${this.#filePath}.${process.pid}.tmp`;
		fs.writeFileSync(tmpPath, JSON.stringify({ version: FORMAT_VERSION, ...state }));
		fs.renameSync(tmpPath, this.#filePath);
	}

	delete() {
		fs.rmSync(this.#filePath, { force: true });
	}
}
