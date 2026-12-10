module.exports = function ($config) {
	$config.addGlobalData("second", "second");
	$config.addGlobalData("both", "second");
	return { markdownTemplateEngine: "liquid" };
};
