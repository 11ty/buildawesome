export const data = {
  title: "From JS",
  layout: "base.njk",
  tags: ["posts"],
  meta: { author: "Zach" },
};

export function render(data) {
  return `<p>${data.title}</p>`;
}
