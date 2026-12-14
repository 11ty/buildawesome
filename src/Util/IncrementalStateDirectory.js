// No Node.js imports: `UserConfig` reads this in the browser bundle too
export const incrementalStateOptions = {
	// `false` turns persistence off: the test suite does so, apart from its cold start tests
	directory: ".cache/buildawesome",
};
