// Minimal `process` for the browser, matching the surface of the `process/browser` package.
function noop() {}

function unsupported(name) {
	return function () {
		throw new Error(`process.${name} is not supported`);
	};
}

export default {
	title: "browser",
	browser: true,
	env: {},
	argv: [],
	version: "", // empty string avoids errors in version regex checks
	versions: {},
	nextTick(fn, ...args) {
		queueMicrotask(() => fn(...args));
	},
	on: noop,
	addListener: noop,
	once: noop,
	off: noop,
	removeListener: noop,
	removeAllListeners: noop,
	emit: noop,
	prependListener: noop,
	prependOnceListener: noop,
	listeners() {
		return [];
	},
	binding: unsupported("binding"),
	cwd() {
		return "/";
	},
	chdir: unsupported("chdir"),
	umask() {
		return 0;
	},
};
