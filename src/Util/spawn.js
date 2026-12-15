import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * @param {string} command
 * @param {string[]} args
 * @param {import("node:child_process").ExecFileOptions} [options]
 * @returns {Promise<string>}
 */
export async function spawnAsync(command, args, options) {
	// The default 1 MiB `maxBuffer` kills processes with large output.
	let { stdout } = await execFileAsync(command, args, {
		maxBuffer: Infinity,
		...options,
		encoding: "utf8",
	});
	return stdout;
}
