const { format } = require("prettier");

module.exports = function (config) {
  /* {
    template,
    inputPath,
    outputPath,
    url,
    data,
    date
  } */

  return {
    markdownTemplateEngine: "njk",
    templateFormats: ["md", "njk"],

    pathPrefix: "/testdir",

    keys: {
      package: "pkg2",
    },
    transforms: {
      prettyHtml: async function (str, outputPath) {
        if (outputPath.split(".").pop() === "html") {
          return (await format(str, { parser: "html" })).trim();
        } else {
          return str;
        }
      },
    },
    nunjucksFilters: {
      testing: (str) => {
        return str;
      },
    },
  };
};
