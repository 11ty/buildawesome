import path from "node:path";
import { spawnAsync } from "./spawn.js";
import memoize from "./MemoizeFunction.js";
import { createDebug } from "./DebugLogUtil.js";

const debug = createDebug("Git");
const debugBenchmark = createDebug("Benchmark");

const debugShallowClone = memoize(async function () {
	// Skips the extra process when debug output is off.
	if (!debug.enabled) {
		return;
	}

	try {
		let output = await spawnAsync("git", ["rev-parse", "--is-shallow-repository"]);
		if (output.trim() === "true") {
			debug(
				"This repository is a shallow clone, so git dates may be wrong. Fetch the full history to fix this (e.g. `git fetch --unshallow`).",
			);
		}
	} catch {
		// The date lookups report errors.
	}
});

// Logs one total for each group of overlapping calls.
function debugTotal(label, callback) {
	let pending = 0;
	let count = 0;
	let start = 0;

	return async function (...args) {
		if (pending++ === 0) {
			count = 0;
			start = performance.now();
		}
		count++;

		try {
			return await callback(...args);
		} finally {
			if (--pending === 0) {
				debugBenchmark("%s: %o× in %oms", label, count, Math.round(performance.now() - start));
			}
		}
	};
}

const fetchCreatedTimestamp = debugTotal("git Created", async function (filePath) {
	try {
		let timestamp = await spawnAsync(
			"git",
			// Formats https://www.git-scm.com/docs/git-log#_pretty_formats
			// %at author date, UNIX timestamp
			["log", "--diff-filter=A", "--follow", "-1", "--format=%at", filePath],
		);
		// parseInt removes trailing \n
		return parseInt(timestamp, 10) * 1000;
	} catch (e) {
		// Missing `git` is surfaced so Template can warn about it.
		if (/** @type {NodeJS.ErrnoException} */ (e)?.code === "ENOENT") {
			throw e;
		}
	}
});

const getCreatedTimestamp = memoize(async function (filePath) {
	await debugShallowClone();

	return fetchCreatedTimestamp(filePath);
});

// One pass over the working directory only beats one process per file on larger sites.
const BATCH_THRESHOLD = 100;

let updatedRequestCount = 0;

const fetchAllUpdatedTimestamps = debugTotal(
	"git Last Modified (batched process)",
	async function () {
		/** @type {Map<string, number>} */
		let timestamps = new Map();
		let prefix, files, commits;
		try {
			[prefix, files, commits] = await Promise.all([
				spawnAsync("git", ["rev-parse", "--show-prefix"]),
				// Experimental, requires Git 2.52+
				spawnAsync("git", ["last-modified", "--recursive", "-z", "--", "."]),
				spawnAsync("git", ["log", "--no-show-signature", "--format=%H %at"]),
			]);
		} catch {
			// Callers fall back to one process per file, which reports errors.
			return timestamps;
		}

		let commitDates = new Map(
			commits.split("\n").map((line) => /** @type {[string, string]} */ (line.split(" "))),
		);

		// Paths are relative to the repository root, not the working directory.
		prefix = prefix.replace(/\r?\n$/, "");
		for (let entry of files.split("\0")) {
			let tabIndex = entry.indexOf("\t");
			let filePath = entry.slice(tabIndex + 1);
			let commitDate = commitDates.get(entry.slice(0, tabIndex));
			if (commitDate && filePath.startsWith(prefix)) {
				timestamps.set(filePath.slice(prefix.length), parseInt(commitDate, 10) * 1000);
			}
		}
		return timestamps;
	},
);

const getAllUpdatedTimestamps = memoize(fetchAllUpdatedTimestamps);

const fetchUpdatedTimestamp = debugTotal(
	"git Last Modified (one process per file, not batched)",
	async function (filePath) {
		try {
			let timestamp = await spawnAsync(
				"git",
				// Formats https://www.git-scm.com/docs/git-log#_pretty_formats
				// %at author date, UNIX timestamp
				["log", "-1", "--format=%at", filePath],
			);
			return parseInt(timestamp, 10) * 1000;
		} catch (e) {
			// Missing `git` is surfaced so Template can warn about it.
			if (/** @type {NodeJS.ErrnoException} */ (e)?.code === "ENOENT") {
				throw e;
			}
		}
	},
);

const getUpdatedTimestamp = memoize(async function (filePath) {
	await debugShallowClone();
	if (++updatedRequestCount > BATCH_THRESHOLD) {
		let timestamp = (await getAllUpdatedTimestamps()).get(path.posix.normalize(filePath));
		if (timestamp) {
			return timestamp;
		}
	}

	return fetchUpdatedTimestamp(filePath);
});

export { getCreatedTimestamp, getUpdatedTimestamp };
