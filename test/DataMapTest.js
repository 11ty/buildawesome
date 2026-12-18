import test from "node:test";
import fs from "node:fs";

import Eleventy from "../src/Core.js";
import { DataCascade } from "../src/Data/DataCascade.js";
import getCollectionItem from "../src/Filters/GetCollectionItem.js";
import {
  ArgumentHelper,
  COMPUTED_PATH,
  DATA_MAP_EVENT,
  DataMap,
  finalizeMarkers,
  LocationFactory,
  ObjectLocation,
  ReadonlyLocation,
} from "../src/Data/DataSourceLocation.js";

const FLAG = "INTERNAL_DATA_LOCATION_MAPPING";

// Data maps are rendered only for a listener, and held in memory rather than written to the output folder
// The values block is tested on its own, so the rest compare markers only
const VALUES_MARKER = /\{via-values::([^}]*)\}/;
const PAGE_MARKER = /\{via-page::([^}]*)\}/;
function collectDataMaps(eleventyConfig, maps, values = {}, pages = {}) {
  eleventyConfig.on(DATA_MAP_EVENT, ({ url, content }) => {
    let encoded = content?.match(VALUES_MARKER)?.[1];
    values[url] = encoded ? JSON.parse(decodeURIComponent(encoded)) : {};
    let page = content?.match(PAGE_MARKER)?.[1];
    pages[url] = page ? JSON.parse(decodeURIComponent(page)) : undefined;
    maps[url] = content?.replace(VALUES_MARKER, "").replace(PAGE_MARKER, "");
  });
}

test("DataMap wraps located primitives and leaves null alone", (t) => {
  let data = { title: "Hello", empty: "", zero: 0, draft: false, missing: null, nested: { count: 3 }, computed: "Computed" };
  let proxy = DataMap.create(data, {
    title: LocationFactory("Hello", "index.njk", "title"),
    empty: LocationFactory("", "index.njk", "empty"),
    zero: LocationFactory(0, "index.njk", "zero"),
    draft: LocationFactory(false, "index.njk", "draft"),
    missing: LocationFactory(null, "index.njk", "missing"),
    nested: { count: LocationFactory(3, "_data/nested.json", "count") },
    computed: new ReadonlyLocation("computed"),
  });

  t.assert.strictEqual(ArgumentHelper.hasLocation(proxy.title), true);
  t.assert.strictEqual(finalizeMarkers(proxy.title.toString()), "{via::index.njk::title::5::title::::title}");
  t.assert.strictEqual(finalizeMarkers(proxy.nested.count.toString()), "{via::_data/nested.json::count::1::nested.count::::nested.count}");
  // Values that can’t be written aren’t tracked
  t.assert.strictEqual(proxy.computed, "Computed");
  t.assert.strictEqual(finalizeMarkers(proxy.empty.toString()), "{via::index.njk::empty::0::empty::::empty}");
  t.assert.strictEqual(finalizeMarkers(proxy.zero.toString()), "{via::index.njk::zero::1::zero::::zero}");
  t.assert.strictEqual(finalizeMarkers(proxy.draft.toString()), "{via::index.njk::draft::5::draft::::draft}");
  t.assert.strictEqual(proxy.draft.valueOf(), false);
  t.assert.strictEqual(proxy.missing, null);
  t.assert.strictEqual(proxy.nested, proxy.nested);
});

test("wrapFilter passes real values and re-wraps results", (t) => {
  let entries = [{ data: { title: "A" } }, { data: { title: "B" } }];
  let data = { title: "Hello", posts: entries };
  let proxy = DataMap.create(data, {
    title: LocationFactory("Hello", "index.njk", "title"),
    posts: [
      { data: { title: LocationFactory("A", "a.njk", "title") } },
      { data: { title: LocationFactory("B", "b.njk", "title") } },
    ],
  });

  let received = [];
  let identity = ArgumentHelper.wrapFilter((value) => {
    received.push(typeof value);
    return value;
  });
  let upper = ArgumentHelper.wrapFilter((value) => value.toUpperCase());
  let reverse = ArgumentHelper.wrapFilter((arr) => {
    received.push(Array.isArray(arr) && arr[0] === entries[0]);
    return [...arr].reverse();
  });

  t.assert.strictEqual(finalizeMarkers(identity(proxy.title).toString()), "{via::index.njk::title::5::title::::title}");
  t.assert.strictEqual(finalizeMarkers(upper(proxy.title).toString()), "{via::index.njk::title::5::title::readonly::title}");
  t.assert.strictEqual(upper(proxy.title).valueOf(), "HELLO");

  let reversed = reverse(proxy.posts);
  t.assert.strictEqual(finalizeMarkers(reversed[0].data.title.toString()), "{via::b.njk::title::1::posts[1].data.title::::posts[1].data.title}");
  t.assert.deepStrictEqual(received, ["string", true]);
});

test("A filter’s many strings from a large collection are located from one walk of it", (t) => {
  // 500 items, each with a unique title and slug and a kind and author they share, two titles alike, and the
  // first item’s values listed again in another item (the same locations by two paths)
  let entries = Array.from({ length: 500 }, (_, i) => ({
    title: i < 2 ? "Same" : `Post ${i}`,
    slug: `post-${i}`,
    kind: i % 2 ? "odd" : "even",
    author: "Zach",
  }));
  let itemLocations = entries.map((entry, i) =>
    Object.fromEntries(
      Object.entries(entry).map(([key, value]) => [key, LocationFactory(value, `posts/${i}.md`, key)]),
    ),
  );
  entries.push({ ...entries[0] });
  itemLocations.push({ ...itemLocations[0] });
  let proxy = DataMap.create({ items: entries }, { items: itemLocations });

  // The old walk, once per string, for what each is expected to be
  let expected = (value) => {
    let found = new Map();
    let seen = new Set();
    let walk = (node, paths) => {
      if (ArgumentHelper.hasLocation(node)) {
        if (node.getOriginalValue() === value && node.location.filePath) {
          found.set(`${node.location.filePath}#${node.location.selectorLocation}`, { ...paths, ...node.location });
        }
      } else if (node && typeof node === "object" && !seen.has(node)) {
        seen.add(node);
        let isArray = Array.isArray(node);
        for (let key of Object.keys(node)) {
          walk(node[key], {
            accessPath: DataMap.cascadePath(paths.accessPath, key, isArray),
            cascadePath: DataMap.cascadePath(paths.cascadePath, key, isArray),
          });
        }
      }
    };
    walk(itemLocations, { accessPath: "items", cascadePath: "items" });
    return found.size === 1 ? found.values().next().value : undefined;
  };

  let strings = ArgumentHelper.wrapFilter((items) => items.flatMap((item) => Object.values(item)));
  let visits = DataMap.indexVisits;
  let result = strings(proxy.items);
  let walked = DataMap.indexVisits - visits;
  t.assert.strictEqual(result.length, 501 * 4);

  let located = 0;
  for (let entry of result) {
    let value = String(entry);
    let location = expected(value);
    if (location) {
      located++;
      t.assert.strictEqual(ArgumentHelper.hasLocation(entry), true, value);
      t.assert.partialDeepStrictEqual(entry.location, {
        filePath: location.filePath,
        selectorLocation: location.selectorLocation,
        accessPath: location.accessPath,
        cascadePath: location.cascadePath,
      });
    } else {
      t.assert.strictEqual(ArgumentHelper.hasLocation(entry), false, value);
    }
  }
  // 498 unique titles, 499 unique slugs, and the first item’s slug in both places it’s listed, the same
  // location reached by two paths, named by the last
  t.assert.strictEqual(located, 498 + 499 + 2);
  t.assert.strictEqual(expected("post-0").accessPath, "items[500].slug");
  t.assert.strictEqual(result.some((entry) => entry.location?.accessPath === "items[500].slug"), true);
  // Not “Same”, “odd” or “Zach”, found at more than one location
  t.assert.strictEqual(result.filter((entry) => String(entry) === "Same").some((entry) => ArgumentHelper.hasLocation(entry)), false);

  // Its tree walked once (its 501 containers and their 2,004 values), not once for each of its 2,004 strings
  t.assert.strictEqual(walked, 1 + 501 + 501 * 4);
  // And not again, for the same collection on the next page
  visits = DataMap.indexVisits;
  strings(proxy.items);
  t.assert.strictEqual(DataMap.indexVisits - visits, 0);
});

test("rewrap finds known objects nested in new plain objects", (t) => {
  let entries = [
    { data: { eleventyNavigation: { key: "Home" } } },
    { data: { eleventyNavigation: { key: "About", parent: "Home" } } },
  ];
  let proxy = DataMap.create(
    { collections: { all: entries } },
    {
      collections: {
        all: [
          { data: { eleventyNavigation: { key: LocationFactory("Home", "index.njk", "eleventyNavigation.key") } } },
          { data: { eleventyNavigation: { key: LocationFactory("About", "about.njk", "eleventyNavigation.key") } } },
        ],
      },
    },
  );

  // Similar to the shape returned by the navigation plugin
  let navigation = ArgumentHelper.wrapFilter((all) => {
    return [
      {
        key: all[0].data.eleventyNavigation.key,
        data: all[0].data,
        children: [{ key: all[1].data.eleventyNavigation.key, data: all[1].data, children: [] }],
      },
    ];
  });

  let [home] = navigation(proxy.collections.all);
  t.assert.strictEqual(finalizeMarkers(home.key.toString()), "{via::index.njk::eleventyNavigation.key::4::collections.all[0].data.eleventyNavigation.key::::collections.all[0].data.eleventyNavigation.key}");
  t.assert.strictEqual(finalizeMarkers(home.data.eleventyNavigation.key.toString()), "{via::index.njk::eleventyNavigation.key::4::collections.all[0].data.eleventyNavigation.key::::collections.all[0].data.eleventyNavigation.key}");
  t.assert.strictEqual(finalizeMarkers(home.children[0].key.toString()), "{via::about.njk::eleventyNavigation.key::5::collections.all[1].data.eleventyNavigation.key::::collections.all[1].data.eleventyNavigation.key}");
  t.assert.strictEqual(finalizeMarkers(home.children[0].data.eleventyNavigation.key.toString()), "{via::about.njk::eleventyNavigation.key::5::collections.all[1].data.eleventyNavigation.key::::collections.all[1].data.eleventyNavigation.key}");
});

test("rewrap matches strings copied from sibling data by value", (t) => {
  let entries = [{ data: { title: "Same", eleventyNavigation: { key: "Home", order: 1 } } }, { data: { title: "Same", other: "Same" } }];
  let proxy = DataMap.create(
    { collections: { all: entries } },
    {
      collections: {
        all: [
          { data: { title: LocationFactory("Same", "index.njk", "title"), eleventyNavigation: { key: LocationFactory("Home", "index.njk", "eleventyNavigation.key") } } },
          { data: { title: LocationFactory("Same", "about.njk", "title"), other: LocationFactory("Same", "about.njk", "other") } },
        ],
      },
    },
  );

  // Copies primitives like the navigation plugin, which also defaults `title` to `key`
  let navigation = ArgumentHelper.wrapFilter((all) =>
    all.map(({ data }) => Object.assign({ data }, data.eleventyNavigation, { title: data.eleventyNavigation?.key ?? data.title })),
  );

  let [home, about] = navigation(proxy.collections.all);
  t.assert.strictEqual(finalizeMarkers(home.title.toString()), "{via::index.njk::eleventyNavigation.key::4::collections.all[0].data.eleventyNavigation.key::::collections.all[0].data.eleventyNavigation.key}");
  t.assert.strictEqual(home.order, 1);
  // Ambiguous: found at two locations
  t.assert.strictEqual(about.title, "Same");
});

test("Objects returned from filters carry their sources to later filters", (t) => {
  let proxy = DataMap.create({ date: "2023-01-23" }, { date: LocationFactory("2023-01-23", "content/blog/fifthpost.md", "date") });

  let toDate = ArgumentHelper.wrapFilter((value) => new Date(value));
  let readableDate = ArgumentHelper.wrapFilter((date) => {
    t.assert.strictEqual(date instanceof Date, true);
    return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  });

  let date = toDate(proxy.date);
  t.assert.strictEqual(date instanceof Date, true);

  let readable = readableDate(date);
  t.assert.strictEqual(readable.valueOf(), "23 January 2023");
  t.assert.strictEqual(finalizeMarkers(readable.toString()), "{via::content/blog/fifthpost.md::date::15::date::readonly::date}");

  // No located arguments
  t.assert.strictEqual(readableDate(new Date("2023-01-23")), "23 January 2023");
});

test("Values that can’t be written aren’t tracked, through filters too", (t) => {
  let date = new Date("2023-01-23T00:00:00Z");
  let supplied = DataMap.create(
    { page: { date } },
    { page: { date: new ObjectLocation({ filePath: "11ty_readonly", selectorLocation: "page.date" }) } },
  );
  t.assert.strictEqual(`${supplied.page.date}`, String(date));
  t.assert.strictEqual(ArgumentHelper.wrapFilter((value) => value.getUTCFullYear())(supplied.page.date), 2023);

  let proxy = DataMap.create(
    { headline: "Computed headline", title: "Hi", site: "Site" },
    {
      headline: new ReadonlyLocation("headline", COMPUTED_PATH),
      title: LocationFactory("Hi", "index.njk", "title"),
      // A JavaScript data file can’t be written
      site: LocationFactory("Site", "_data/site.js", "site", true),
    },
  );
  t.assert.strictEqual(proxy.headline, "Computed headline");
  t.assert.strictEqual(proxy.site, "Site");
  t.assert.strictEqual(ArgumentHelper.wrapFilter((value) => value.toUpperCase())(proxy.headline), "COMPUTED HEADLINE");

  // Mixed with a value that can be written, it’s credited to that one, changed by the filter
  let join = ArgumentHelper.wrapFilter((a, b) => `${a} ${b}`);
  t.assert.strictEqual(finalizeMarkers(join(proxy.headline, proxy.title).toString()), "{via::index.njk::title::20::title::readonly::title}");
});

test("Keys that aren’t plain names are quoted in brackets", (t) => {
  let locations = DataCascade.getMappingObject(
    { title: "a", "my-key": "b", nested: { "og.image": "c", 404: "d" } },
    "index.njk",
  );
  t.assert.strictEqual(locations.title.location.selectorLocation, "title");
  t.assert.strictEqual(locations["my-key"].location.selectorLocation, '["my-key"]');
  t.assert.strictEqual(locations.nested["og.image"].location.selectorLocation, 'nested["og.image"]');
  t.assert.strictEqual(locations.nested[404].location.selectorLocation, "nested.404");
});

test("Repeated sources are labeled once", (t) => {
  let proxy = DataMap.create(
    { tags: ["blog"] },
    { tags: [LocationFactory("blog", "content/blog/thirdpost.md", "tags[0]")] },
  );

  let join = ArgumentHelper.wrapFilter((a, b) => `${a}-${b}`);
  t.assert.strictEqual(
    finalizeMarkers(join(proxy.tags[0], proxy.tags[0]).toString()),
    "{via::content/blog/thirdpost.md::tags[0]::9::tags[0]::readonly::tags[0]}",
  );
});

test("Objects reused by filters outside the data map render are not labeled", (t) => {
  let proxy = DataMap.create({ date: "2023-01-23" }, { date: LocationFactory("2023-01-23", "content/blog/fifthpost.md", "date") });

  // Cached result shared by the data map render and the normal render
  let cached = new Date("2023-01-23");
  let toDate = ArgumentHelper.wrapFilter(() => cached);
  let year = ArgumentHelper.wrapFilter((date) => date.getUTCFullYear());

  t.assert.strictEqual(finalizeMarkers(year(toDate(proxy.date)).toString()), "{via::content/blog/fifthpost.md::date::4::date::readonly::date}");
  t.assert.strictEqual(year(toDate("2023-01-23")), 2023);
  t.assert.strictEqual(toDate(proxy.date).getUTCFullYear(), 2023);
});

test("rewrap matches strings copied into a new array by value", (t) => {
  let data = { tags: ["posts", "second tag", "dupe", "dupe"] };
  let proxy = DataMap.create(data, {
    tags: data.tags.map((tag, index) => LocationFactory(tag, "blog.data.js", `tags[${index}]`)),
  });

  // Copies strings into a new array, like `filterTagList`
  let filterTagList = ArgumentHelper.wrapFilter((tags) => tags.filter((tag) => tag !== "posts"));

  let [tag, ...ambiguous] = filterTagList(proxy.tags);
  t.assert.strictEqual(finalizeMarkers(tag.toString()), "{via::blog.data.js::tags[1]::10::tags[1]::::tags[1]}");
  // Ambiguous: the same value is at two locations
  t.assert.deepStrictEqual(ambiguous, ["dupe", "dupe"]);
});

test("getCollectionItem matches a page whose values carry locations", (t) => {
  let items = [
    { inputPath: "./second.md", outputPath: "_site/second/index.html", url: "/second/", data: { title: "Second" } },
    { inputPath: "./third.md", outputPath: "_site/third/index.html", url: "/third/", data: { title: "Third" } },
  ];
  let data = { collections: { posts: items }, page: { inputPath: "./third.md", outputPath: "_site/third/index.html", url: "/third/" } };
  let proxy = DataMap.create(data, {
    collections: { posts: items.map((item) => ({ data: { title: LocationFactory(item.data.title, item.inputPath, "title") } })) },
    // `page.url` and `page.outputPath` are located when `permalink` is a string
    page: {
      url: LocationFactory("/third/", "third.md", "permalink"),
      outputPath: LocationFactory("_site/third/index.html", "third.md", "permalink"),
    },
  });

  let previous = ArgumentHelper.wrapFilter((collection) => getCollectionItem(collection, proxy.page, -1));
  t.assert.strictEqual(finalizeMarkers(previous(proxy.collections.posts).data.title.toString()), "{via::./second.md::title::6::collections.posts[0].data.title::::collections.posts[0].data.title}");
});

test("Collection values keep their markers through chained filters", async (t) => {
  let maps = {};
  let elev = new Eleventy("test/stubs-data-map-chained/", "test/stubs-data-map-chained/_site", {
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      eleventyConfig.addFilter("head", (array, n) => array.slice(0, n));
      collectDataMaps(eleventyConfig, maps);
    },
  });
  elev.disableLogger();
  await elev.write();

  let dir = "test/stubs-data-map-chained/blog";
  t.assert.strictEqual(
    maps["/"].trim(),
    "{via-version::1}" +
      `<b>{via::${dir}/second.md::title::6::title::::collections.posts[1].data.title}</b>` +
      `<b>{via::${dir}/first.md::title::5::title::::collections.posts[0].data.title}</b>`,
  );
});

test("Markers carry the cascade path and the file each value came from", async (t) => {
  let maps = {};
  let elev = new Eleventy("test/stubs-data-map-cascade/", "test/stubs-data-map-cascade/_site", {
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      collectDataMaps(eleventyConfig, maps);
      eleventyConfig.addFilter("shout", (value) => String(value).toUpperCase());
    },
  });
  elev.disableLogger();
  await elev.write();

  let map = maps["/"];
  t.assert.strictEqual(
    map.trim(),
    "{via-version::1}" +
      // JavaScript data is edited through its sidecar, so it’s tracked like the rest, shared
      "<h1>{via::test/stubs-data-map-cascade/_data/metadata.js::title::7::metadata.title::shared::metadata.title}</h1>" +
      "<p>{via::test/stubs-data-map-cascade/_data/metadata.js::author.name::4::metadata.author.name::shared::metadata.author.name}</p>" +
      // Collection entry values keep the names their own template gives them,
      // and a collection item’s `url` is named for the `permalink` that produced it
      "<u>{via::test/stubs-data-map-cascade/blog/permalinked.njk::permalink::12::permalink::::collections.posts[0].url}</u>" +
      "<i>{via::test/stubs-data-map-cascade/blog/permalinked.njk::title::11::title::::collections.posts[0].data.title}</i>" +
      "<s>{via::test/stubs-data-map-cascade/blog/blog.data.js::section::4::section::shared::collections.posts[0].data.section}</s>" +
      // Changed by a filter: edited from what its file holds
      "<b>{via::test/stubs-data-map-cascade/blog/permalinked.njk::title::11::title::readonly::collections.posts[0].data.title}</b>" +
      // A URL Eleventy derived from the file path has no declaration
      "<u>/blog/post/</u>" +
      "<i>{via::test/stubs-data-map-cascade/blog/post.md::title::4::title::::collections.posts[1].data.title}</i>" +
      "<s>{via::test/stubs-data-map-cascade/blog/blog.data.js::section::4::section::shared::collections.posts[1].data.section}</s>" +
      "<b>{via::test/stubs-data-map-cascade/blog/post.md::title::4::title::readonly::collections.posts[1].data.title}</b>",
  );

  // JSON and JavaScript data are written through their sidecars. Each local data file is credited with its own keys
  let file = "test/stubs-data-map-cascade";
  t.assert.strictEqual(
    maps["/sources/"].trim(),
    "{via-version::1}" +
      `<s>{via::${file}/_data/site.json::motto::2::site.motto::shared::site.motto}</s>` +
      `<i>{via::${file}/blog/blog.data.js::section::4::section::shared::collections.posts[0].data.section}</i><u></u>` +
      `<i>{via::${file}/blog/blog.data.js::section::4::section::shared::collections.posts[1].data.section}</i>` +
      `<u>{via::${file}/blog/post.data.json::series::3::series::::collections.posts[1].data.series}</u>`,
  );

  // A `date` declared in front matter is named `date`, and one Eleventy derived isn’t tracked
  let dates = maps["/dates/"];
  t.assert.doesNotMatch(dates, /post\.md::page\.date/);
  t.assert.match(
    dates,
    /<f>\{via::test\/stubs-data-map-cascade\/blog\/permalinked\.njk::date::\d+::date::readonly::collections\.posts\[0\]\.date\}<\/f>/,
  );
});

test("Nunjucks built-in filters receive real values", async (t) => {
  let maps = {};
  let elev = new Eleventy("test/stubs-data-map-njk-builtins/", "test/stubs-data-map-njk-builtins/_site", {
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      collectDataMaps(eleventyConfig, maps);
      eleventyConfig.addTemplate(
        "index.njk",
        `---
title: Hello
amp: "a & b"
tags:
  - news
  - eleventy
---
<a>{{ title | safe }}</a><b>{{ title | upper }}</b><c>{{ tags | first }}</c><d>{{ tags | length }}</d><f>{{ amp | escape }}</f><h>{{ missing | default(title) }}</h>{% for tag in tags | reverse %}<j>{{ tag }}</j>{% endfor %}<k>{{ "<b>" | safe }}</k>`,
      );
    },
  });
  elev.disableLogger();
  await elev.write();

  let dir = "test/stubs-data-map-njk-builtins/_site";
  let file = "test/stubs-data-map-njk-builtins/index.njk";
  t.assert.strictEqual(
    fs.readFileSync(`${dir}/index.html`, "utf8"),
    "<a>Hello</a><b>HELLO</b><c>news</c><d>2</d><f>a &amp; b</f><h>Hello</h><j>eleventy</j><j>news</j><k><b></k>",
  );
  t.assert.strictEqual(
    maps["/"],
    "{via-version::1}" +
      // `safe` and `default` return the value unchanged, so it stays editable
      `<a>{via::${file}::title::5::title::::title}</a>` +
      `<b>{via::${file}::title::5::title::readonly::title}</b>` +
      // A string taken out of located data keeps its location
      `<c>{via::${file}::tags[0]::4::tags[0]::::tags[0]}</c>` +
      "<d>2</d>" +
      `<f>{via::${file}::amp::9::amp::readonly::amp}</f>` +
      `<h>{via::${file}::title::5::title::::title}</h>` +
      `<j>{via::${file}::tags[1]::8::tags[1]::::tags[1]}</j>` +
      `<j>{via::${file}::tags[0]::4::tags[0]::::tags[0]}</j>` +
      "<k><b></k>",
  );
});

test("Liquid prints markers for output and compares real values", async (t) => {
  let maps = {};
  let elev = new Eleventy("test/stubs-data-map-liquid/", "test/stubs-data-map-liquid/_site", {
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      collectDataMaps(eleventyConfig, maps);
      // A user’s own escaping still applies to values without a marker
      eleventyConfig.setLiquidOptions({ outputEscape: "escape" });
      eleventyConfig.addTemplate(
        "index.liquid",
        `---
title: Hello
tags:
  - news
---
<p>{{ title }}</p>{% if title == "Hello" %}<i>eq</i>{% endif %}{% if tags contains "news" %}<i>contains</i>{% endif %}<u>{{ title | upcase }}</u><s>{{ "<b>" }}</s>`,
      );
    },
  });
  elev.disableLogger();
  await elev.write();

  let html = fs.readFileSync("test/stubs-data-map-liquid/_site/index.html", "utf8");
  let map = maps["/"];

  t.assert.strictEqual(html, "<p>Hello</p><i>eq</i><i>contains</i><u>HELLO</u><s>&lt;b&gt;</s>");
  t.assert.strictEqual(
    map,
    "{via-version::1}<p>{via::test/stubs-data-map-liquid/index.liquid::title::5::title::::title}</p><i>eq</i><i>contains</i><u>{via::test/stubs-data-map-liquid/index.liquid::title::5::title::readonly::title}</u><s>&lt;b&gt;</s>",
  );
});

test("Liquid built-in filters receive real values, including generator filters", async (t) => {
  let maps = {};
  let elev = new Eleventy("test/stubs-data-map-liquid-builtins/", "test/stubs-data-map-liquid-builtins/_site", {
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      collectDataMaps(eleventyConfig, maps);
      eleventyConfig.addTemplate(
        "index.liquid",
        `---
title: Hello
tags:
  - news
  - eleventy
people:
  - name: Zed
    order: 2
  - name: Amy
    order: 1
---
<a>{{ title | upcase }}</a><b>{{ tags | first }}</b><c>{{ tags | size }}</c><e>{{ missing | default: title }}</e>{% assign sorted = people | sort: "order" %}{% for person in sorted %}<f>{{ person.name }}</f>{% endfor %}{% assign found = people | where: "name", "Zed" %}<g>{{ found[0].name }}</g>`,
      );
    },
  });
  elev.disableLogger();
  await elev.write();

  let dir = "test/stubs-data-map-liquid-builtins/_site";
  let file = "test/stubs-data-map-liquid-builtins/index.liquid";
  t.assert.strictEqual(
    fs.readFileSync(`${dir}/index.html`, "utf8"),
    "<a>HELLO</a><b>news</b><c>2</c><e>Hello</e><f>Amy</f><f>Zed</f><g>Zed</g>",
  );
  t.assert.strictEqual(
    maps["/"],
    "{via-version::1}" +
      `<a>{via::${file}::title::5::title::readonly::title}</a>` +
      `<b>{via::${file}::tags[0]::4::tags[0]::::tags[0]}</b>` +
      "<c>2</c>" +
      `<e>{via::${file}::title::5::title::::title}</e>` +
      // `sort` and `where` are generator filters
      `<f>{via::${file}::people[1].name::3::people[1].name::::people[1].name}</f>` +
      `<f>{via::${file}::people[0].name::3::people[0].name::::people[0].name}</f>` +
      `<g>{via::${file}::people[0].name::3::people[0].name::::people[0].name}</g>`,
  );
});

test("A .11ty.js data export can’t be written, so it isn’t tracked", async (t) => {
  let maps = {};
  let elev = new Eleventy("test/stubs-data-map-11tyjs/", "test/stubs-data-map-11tyjs/_site", {
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      collectDataMaps(eleventyConfig, maps);
    },
  });
  elev.disableLogger();
  await elev.write();

  let dir = "test/stubs-data-map-11tyjs/_site";
  let file = "test/stubs-data-map-11tyjs/post.11ty.js";

  // Through a Nunjucks layout. The template literal in `render` prints real text, as before.
  t.assert.strictEqual(
    maps["/post/"],
    "{via-version::1}" +
      `<h1>From JS</h1>` +
      `<h2>Zach</h2>` +
      `{via-start::${file}::content}<p>From JS</p>{via-end}`,
  );

  // Through a collection
  t.assert.strictEqual(
    maps["/"],
    `{via-version::1}<a>From JS</a>`,
  );
});

test("Data maps are rendered only for a listener, and never written to the output folder", async (t) => {
  async function build(listen) {
    let calls = 0;
    let elev = new Eleventy("test/stubs-data-map-listener/", "test/stubs-data-map-listener/_site", {
      config(eleventyConfig) {
        eleventyConfig.addExperimentalBehavior(FLAG);
        if (listen) {
          collectDataMaps(eleventyConfig, {});
        }
        // Counts renders: the data map renders the page a second time
        eleventyConfig.addFilter("count", (value) => {
          calls++;
          return value;
        });
        eleventyConfig.addTemplate("index.njk", "---\ntitle: Hi\n---\n{{ title | count }}");
      },
    });
    elev.disableLogger();
    await elev.write();
    return calls;
  }

  t.assert.strictEqual(await build(false), 1);
  t.assert.strictEqual(await build(true), 2);
  t.assert.strictEqual(fs.existsSync("test/stubs-data-map-listener/_site/index.html.map"), false);
});

test("Data maps are still rendered after a watch rebuild", async (t) => {
  let maps = {};
  let elev = new Eleventy("test/stubs-data-map-listener/", "test/stubs-data-map-listener/_site/rebuild", {
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      collectDataMaps(eleventyConfig, maps);
      eleventyConfig.addTemplate("index.njk", "---\ntitle: Hi\n---\n{{ title }}");
    },
  });
  elev.disableLogger();
  await elev.write();
  t.assert.ok(maps["/"]);

  // What a watch rebuild does before writing
  delete maps["/"];
  await elev.restart();
  await elev.init();
  await elev.write();
  t.assert.ok(maps["/"]);
});

test("Filters receive real values in the data map render", async (t) => {
  let received = new Set();
  let maps = {};
  let elev = new Eleventy("test/stubs-data-map/", "test/stubs-data-map/_site", {
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      collectDataMaps(eleventyConfig, maps);
      eleventyConfig.addFilter("shout", (value) => {
        received.add(typeof value);
        return value.toUpperCase();
      });
      eleventyConfig.addFilter("titles", (entries) => {
        received.add(Boolean(entries[0]?.template));
        return entries;
      });
      eleventyConfig.addTemplate(
        "index.njk",
        `---
title: Hello
tags: posts
---
<span>{via::not-a-marker.njk::title::5}</span><meta content="{{ eleventy.version }}"><meta content="{{ buildawesome.generator | safe }}"><a href="{{ page.url }}">{{ pkg.name }}</a><h1>{{ title }}</h1><p>{{ title | shout }}</p>{% for post in collections.posts | titles %}<i>{{ post.data.title }}</i><u>{{ post.url }}</u>{% endfor %}`,
      );
      eleventyConfig.addTemplate("_includes/base.njk", "<main>{{ content | safe }}</main>");
      eleventyConfig.addTemplate("_includes/post.njk", "---\nlayout: base.njk\n---\n<article>{{ content | safe }}</article>");
      eleventyConfig.addTemplate(
        "post.njk",
        `---
layout: post.njk
title: Post
---
<h1>{{ title }}</h1>`,
      );
      eleventyConfig.addTemplate(
        "about.liquid",
        `---
title: About
---
<h1>{{ title | shout }}</h1>`,
      );
    },
  });
  elev.disableLogger();
  await elev.write();

  let map = maps["/"];
  t.assert.ok(map.startsWith("{via-version::1}<span>{\\via::not-a-marker.njk::title::5}</span>"));
  // Eleventy-supplied values and `package.json` can’t be written, so they aren’t tracked
  t.assert.doesNotMatch(map, /11ty_readonly|package\.json/);
  t.assert.ok(
    map.endsWith(
      '<a href="/">@11ty/eleventy</a>' +
        "<h1>{via::test/stubs-data-map/index.njk::title::5::title::::title}</h1><p>{via::test/stubs-data-map/index.njk::title::5::title::readonly::title}</p><i>{via::test/stubs-data-map/index.njk::title::5::title::::title}</i><u>/</u>",
    ),
  );
  t.assert.strictEqual(fs.readFileSync("test/stubs-data-map/_site/about/index.html", "utf8"), "<h1>ABOUT</h1>");
  t.assert.strictEqual(
    maps["/post/"],
    "{via-version::1}<main>{via-start::test/stubs-data-map/_includes/post.njk::content}<article>{via-start::test/stubs-data-map/post.njk::content}<h1>{via::test/stubs-data-map/post.njk::title::4::title::::title}</h1>{via-end}</article>{via-end}</main>",
  );
  t.assert.deepStrictEqual(Array.from(received), ["string", true]);
});

test("Maps carry the values in their files of values the page shows changed", async (t) => {
  let maps = {};
  let values = {};
  let elev = new Eleventy("test/stubs-data-map-values/", "test/stubs-data-map-values/_site", {
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      collectDataMaps(eleventyConfig, maps, values);
      eleventyConfig.addFilter("year", (date) => new Date(date).getUTCFullYear());
    },
  });
  elev.disableLogger();
  await elev.write();

  let file = "test/stubs-data-map-values/index.njk";
  // Filtered, so read-only on the page: edited from these. The unfiltered title needs none
  t.assert.partialDeepStrictEqual(values["/"], {
    [`${file}#published`]: "2018-05-01",
    [`${file}#subtitle`]: "Hello",
  });
  t.assert.match(maps["/"], /::published::4::published::readonly::published\}/);
  // Eleventy’s own `page.date` isn’t tracked
  t.assert.strictEqual(values["/"][`${file}#page.date`], undefined);

  // Front matter it can’t write isn’t tracked
  t.assert.deepStrictEqual(values["/js/"], {});
  t.assert.deepStrictEqual(values["/legacy/"], {});
});

test("An `override:` list is credited to its own file", async (t) => {
  let maps = {};
  let pages = {};
  let elev = new Eleventy("test/stubs-data-map-override/", "test/stubs-data-map-override/_site", {
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      collectDataMaps(eleventyConfig, maps, {}, pages);
    },
  });
  elev.disableLogger();
  await elev.write();

  let dir = "test/stubs-data-map-override/posts";
  // Replaces the directory’s `posts` and the page’s own `tags`. Nunjucks escapes the quotes, which the
  // browser reads back
  let key = "[&quot;override:tags&quot;]";
  t.assert.strictEqual(
    maps["/posts/a/"].trim(),
    "{via-version::1}" +
      `<i>{via::${dir}/a.njk::${key}[0]::3::tags[0]::::tags[0]}</i>` +
      `<i>{via::${dir}/a.njk::${key}[1]::4::tags[1]::::tags[1]}</i>`,
  );
});

test("A value a preprocessor changed is edited as its file declares it", async (t) => {
  let maps = {};
  let values = {};
  let elev = new Eleventy("test/stubs-data-map-preprocessor/", "test/stubs-data-map-preprocessor/_site", {
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      collectDataMaps(eleventyConfig, maps, values);
      eleventyConfig.addPreprocessor("drafts", "*", (data) => {
        if (data.draft) {
          data.title = `${data.title} (draft)`;
        }
      });
    },
  });
  elev.disableLogger();
  await elev.write();

  let file = "test/stubs-data-map-preprocessor/index.njk";
  t.assert.strictEqual(
    maps["/"].trim(),
    `{via-version::1}<h1>{via::${file}::title::10::title::readonly::title}</h1><p>{via::${file}::subtitle::3::subtitle::::subtitle}</p>`,
  );
  t.assert.deepStrictEqual(values["/"], { [`${file}#title`]: "Hi" });
});

test("A computed value is edited as its `source`, the value named like it, or the one it reads", async (t) => {
  let maps = {};
  let values = {};
  let elev = new Eleventy("test/stubs-data-map-computed-source/", "test/stubs-data-map-computed-source/_site", {
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      collectDataMaps(eleventyConfig, maps, values);
    },
  });
  elev.disableLogger();
  let warnings = [];
  elev.logger.warn = (message) => warnings.push(message);
  await elev.write();

  let one = "test/stubs-data-map-computed-source/posts/one.md";
  // Its own front matter `title`, changed: read-only as shown, edited from what the file holds. `draft` isn’t set, so it’s ignored
  t.assert.match(maps["/posts/one/"], new RegExp(`<h1>\\{via::${one}::title::3::title::readonly::title\\}</h1>`));
  // Computed from computed: the same source
  t.assert.match(maps["/posts/one/"], new RegExp(`<h2>\\{via::${one}::title::4::title::readonly::headline\\}</h2>`));
  t.assert.strictEqual(values["/posts/one/"][`${one}#title`], "  One  ");
  // Computed from JavaScript data, edited as that value, through its sidecar
  t.assert.match(
    maps["/posts/one/"],
    /<p>\{via::test\/stubs-data-map-computed-source\/posts\/posts\.11tydata\.js::jsValue::8::jsValue::readonly,shared::fromJs\}<\/p>/,
  );

  // Several sources, none named like it (`title` and `subtitle`), but `$editable` names `subtitle` as its `source`
  t.assert.match(maps["/posts/one/"], new RegExp(`<h3>\\{via::${one}::subtitle::8::subtitle::readonly::summary\\}</h3>`));
  // A `source` it doesn’t read (`headline` names `missing`): warned of, and the automatic choice made instead
  t.assert.ok(warnings.some((message) => /`\$editable\.headline\.source` names `missing`/.test(message)));

  // `title` and `draft` both from its file: edited as the one named like it, `title`
  let two = "test/stubs-data-map-computed-source/posts/two.md";
  t.assert.match(maps["/posts/two/"], new RegExp(`<h1>\\{via::${two}::title::11::title::readonly::title\\}</h1>`));
  t.assert.match(maps["/posts/two/"], new RegExp(`<h2>\\{via::${two}::title::12::title::readonly::headline\\}</h2>`));
  t.assert.strictEqual(values["/posts/two/"][`${two}#title`], "Two");
});

test("Code a page adds to a bundle is output without markers, in the page and its data map", async (t) => {
  let dir = "test/_generated/data-map-bundle";
  fs.rmSync(dir, { recursive: true, force: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(`${dir}/_includes`, { recursive: true });
  fs.writeFileSync(`${dir}/eleventy.config.js`, `export default function($config) { $config.addBundle("css"); };`);
  fs.writeFileSync(
    `${dir}/_includes/layout.njk`,
    `{% css %}b{color:{{ color }}}{% endcss %}<style>{% getBundle "css" %}</style>{{ content | safe }}`,
  );
  fs.writeFileSync(
    `${dir}/index.njk`,
    "---\ncolor: red\nlayout: layout.njk\n---\n{% css %}a{color:{{ color }}}{% endcss %}<p>{{ color }}</p>",
  );

  let maps = {};
  let elev = new Eleventy(dir, `${dir}/_site`, {
    configPath: `${dir}/eleventy.config.js`,
    config(eleventyConfig) {
      eleventyConfig.addExperimentalBehavior(FLAG);
      collectDataMaps(eleventyConfig, maps);
    },
  });
  elev.disableLogger();
  await elev.write();

  let style = "<style>a{color:red}\nb{color:red}</style>";
  t.assert.strictEqual(fs.readFileSync(`${dir}/_site/index.html`, "utf8"), `${style}<p>red</p>`);
  t.assert.ok(maps["/"].includes(style));
  t.assert.match(maps["/"], /<p>\{via::[^}]*::color::3::/);
});
