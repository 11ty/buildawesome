import process from "../../package-bundler/shims/process.js";

// `path` polyfill needs this
globalThis.process ??= process;

// `recursive-copy` needs this (not necessary for CoreFs.js)
globalThis.global ??= globalThis;

// Core needs this
class Buffer {
	static [Symbol.hasInstance](instance) {
		return this.isBuffer(instance);
	}

	static isBuffer() {
		return false;
	}
}

globalThis.Buffer ??= Buffer;
