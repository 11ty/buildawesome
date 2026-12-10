module.exports = function ($config) {
	$config.addGlobalData("first", "first");
	$config.addGlobalData("both", "first");
	return { markdownTemplateEngine: "njk", htmlTemplateEngine: "njk" };
};
