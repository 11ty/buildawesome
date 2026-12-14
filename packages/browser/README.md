<p align="center"><img src="https://www.11ty.dev/img/logo-github.svg" width="200" height="200" alt="eleventy Logo"></p>

# `@11ty/client`

The client (browser-friendly) version of `@11ty/eleventy` Eleventy, a simpler static site generator.

## ➡ [Documentation](https://www.11ty.dev/docs/)

- Star [this repo on GitHub](https://github.com/11ty/buildawesome/)!
- Follow us [on Mastodon `@11ty@neighborhood.11ty.dev`](https://neighborhood.11ty.dev/@11ty)
- Follow us [on Bluesky `@11ty.dev`](https://bsky.app/profile/11ty.dev)
- Install [from npm](https://www.npmjs.com/org/11ty)
- Follow [on GitHub](https://github.com/11ty)
- Watch us [on YouTube](https://www.youtube.com/c/EleventyVideo)
- Chat on [Discord](https://www.11ty.dev/blog/discord/)
- Latest: [![npm Version](https://img.shields.io/npm/v/@11ty/client.svg?style=for-the-badge)](https://www.npmjs.com/package/@11ty/client)

## Installation

```
npm install @11ty/client --save
```

With exports for:

- `@11ty/client`
- `@11ty/client/md` (Markdown Template Engine)
- `@11ty/client/njk` (Nunjucks Template Engine)
- `@11ty/client/liquid` (Liquid Template Engine)
- `@11ty/client/i18n` (i18n Plugin)

The `slugify` filter in `@11ty/client` loads `@sindresorhus/slugify` on first use. A bundler resolves it for you; without one, map the bare specifier in an import map:

```html
<script type="importmap">
	{ "imports": { "@sindresorhus/slugify": "https://esm.sh/@sindresorhus/slugify@4" } }
</script>
```
