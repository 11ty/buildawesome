import { BuildAwesome } from "../../dist/core-minimal.js";
import { Liquid } from "../../dist/formats/liquid.js";

let ba = new BuildAwesome({
	config($config) {
		$config.addEngine("liquid", Liquid);
		$config.setTemplateFormats("liquid");
		$config.addTemplate("index.liquid", `<h1>{{ title }}</h1>`, { title: "Worker" });
	},
});

let [result] = await ba.toJSON();
postMessage(result.content);
