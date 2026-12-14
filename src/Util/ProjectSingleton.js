import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { hash } from "node:crypto";

import { createDebug } from "./DebugLogUtil.js";

const debug = createDebug("ProjectSingleton");

// Long enough for a busy process to answer, short enough not to hold up a build
const CONNECT_TIMEOUT = 500;

// One IPC socket per project, to detect another running process: the kernel releases it on exit, so it never goes stale
export class ProjectSingleton {
	#socketPath;
	/** @type {net.Server|undefined} */
	#server;

	// `directory` is only used where sockets are files (not Windows or Linux)
	constructor(key, directory) {
		this.#socketPath = ProjectSingleton.getSocketPath(key, directory);
	}

	static getSocketPath(key, directory) {
		let name = `buildawesome-${hash("sha1", key).slice(0, 12)}`;
		if (process.platform === "win32") {
			return `\\\\.\\pipe\\${name}`;
		}
		// Abstract namespace: no file system entry
		if (process.platform === "linux") {
			return `\0${name}`;
		}
		// Not `os.tmpdir()`, which depends on `TMPDIR`; relative, because macOS caps socket paths at ~104 bytes
		return path.join(directory, `${name}.sock`);
	}

	// Windows named pipes and Linux abstract sockets have no file
	static #isPipe(socketPath) {
		return socketPath.startsWith("\\\\") || socketPath.startsWith("\0");
	}

	// Returns the other process’s info when one is already listening, otherwise listens and answers with `info`
	async open(info) {
		try {
			await this.#listen(info);
			return;
		} catch (error) {
			if (error.code !== "EADDRINUSE") {
				debug("Unable to listen on %o: %o", this.#socketPath, error);
				return;
			}
		}

		try {
			return await this.#ask();
		} catch (error) {
			// A Unix socket file left by a process that crashed
			if (error.code === "ECONNREFUSED" && !ProjectSingleton.#isPipe(this.#socketPath)) {
				fs.rmSync(this.#socketPath, { force: true });
				await this.#listen(info).catch((e) =>
					debug("Unable to listen on %o: %o", this.#socketPath, e),
				);
				return;
			}
			debug("Unable to reach the process on %o: %o", this.#socketPath, error);
		}
	}

	#listen(info) {
		if (!ProjectSingleton.#isPipe(this.#socketPath)) {
			fs.mkdirSync(path.dirname(this.#socketPath), { recursive: true });
		}
		return new Promise((resolve, reject) => {
			let server = net.createServer((socket) => {
				socket.end(JSON.stringify(info));
			});
			server.once("error", reject);
			server.listen(this.#socketPath, () => {
				server.off("error", reject);
				// Doesn’t keep the process alive
				server.unref();
				this.#server = server;
				resolve();
			});
		});
	}

	#ask() {
		return new Promise((resolve, reject) => {
			let data = "";
			let socket = net.connect(this.#socketPath);
			socket.setTimeout(CONNECT_TIMEOUT, () => socket.destroy(new Error("Timed out")));
			socket.on("data", (chunk) => {
				data += chunk;
			});
			socket.once("error", reject);
			socket.once("end", () => {
				try {
					resolve(JSON.parse(data));
				} catch (error) {
					reject(error);
				}
			});
		});
	}

	close() {
		let server = this.#server;
		this.#server = undefined;
		if (server) {
			return new Promise((resolve) => server.close(() => resolve()));
		}
	}
}
