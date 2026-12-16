import { defineTemplate } from "@11ty/eleventy";
import { html, raw } from "@11ty/eleventy/utils/html";

export const object = defineTemplate({
	data: { title: "Hello" },
	render(data, { slugify }) {
		return html`<h1 id="${slugify(data.title)}">${data.title}</h1>${raw(data.content)}`;
	},
});

export default defineTemplate((data, { slugify }) => slugify(data.title));

// @ts-expect-error
export const invalid = defineTemplate({ render: "Hello" });
