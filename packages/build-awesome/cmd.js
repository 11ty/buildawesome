#!/usr/bin/env node

// Influences console and DEBUG log prefixes; set before the core loads.
process.env.BUILDAWESOME_PACKAGE = "@awesome.me/buildawesome";

const { checkNodeVersion, exec } = await import("@11ty/eleventy/cli");
const { default: BuildAwesome } = await import("./src/Core.js");

checkNodeVersion(BuildAwesome.packageName);
exec(BuildAwesome);
