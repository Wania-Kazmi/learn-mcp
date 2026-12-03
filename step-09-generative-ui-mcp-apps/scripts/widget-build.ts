// Builds the screens in widgets/ into pages the server can hand out.
//
// A screen runs in a frame inside the chat app, and that frame lets it load
// NOTHING from outside: no script from a CDN, no stylesheet, no font. So a
// screen must be one self-contained page, with its script and its styles
// written into it. This file makes that page:
//
//   1. esbuild bundles widgets/main.tsx with everything it imports (React,
//      the MCP Apps library, the code of the three screens) into one script.
//      esbuild is the bundler Wrangler itself uses for the Worker.
//   2. The script and widgets/styles.css are written into one HTML page.
//   3. The page goes to dist/, in two forms: one .html file for each screen,
//      to open and look at, and dist/widgets.generated.ts, which hands the
//      page to the Worker as text (see src/widgets.ts).
//
// ONE BUNDLE, THREE SCREENS. Each screen needs React and the MCP Apps
// library, about 860 kB of script, and adds only a few kB of its own. Three
// separate bundles would put the same 860 kB into the Worker three times.
// So there is one page, and a mark in it says which screen to draw.
//
// dist/ is build output. It is not committed: "npm test", "npm run
// typecheck", "npm run dev" and "npm run deploy" all build it first.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { build, transform } from "esbuild";
import { SCREENS } from "../src/widget-contract.ts";
import { safeInsideScriptElement } from "./inline-script.ts";

/** The mark in the page that the Worker replaces with the screen's name. */
export const SCREEN_MARKER = "__STOCKROOM_SCREEN__";

export type WidgetBuild = { id: string; bytes: number };

/** Builds the page and writes it to dist/. Returns the build's id and the page's size. */
export async function buildWidgets(): Promise<WidgetBuild> {
  const bundled = await build({
    entryPoints: ["widgets/main.tsx"],
    bundle: true,
    write: false,
    // One plain script that runs when the page loads, for browsers of the last few years.
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "none",
    // <Shell /> in a .tsx file becomes a call into React, with no import needed.
    jsx: "automatic",
    // React keeps its checks for developers out of a build that says "production".
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "warning",
  });
  const script = bundled.outputFiles[0]?.text ?? "";
  const styles = (await transform(readFileSync("widgets/styles.css", "utf8"), { loader: "css", minify: true })).code;

  // The script is written into the page itself, so it is made safe for that first (see inline-script.ts).
  const safeScript = safeInsideScriptElement(script);

  const page = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    "<title>Stockroom</title>",
    `<style>${styles}</style>`,
    "</head>",
    "<body>",
    `<div id="root" data-screen="${SCREEN_MARKER}"></div>`,
    `<script type="module">${safeScript}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");

  // The Worker replaces the mark once. It must be there once, and only once.
  if (page.split(SCREEN_MARKER).length !== 2) throw new Error(`The page must hold ${SCREEN_MARKER} exactly once.`);

  // A short name for this exact page. It goes into each screen's address, so
  // a chat app that remembers a screen by its address asks for the new one
  // after every change, instead of showing the old one.
  const id = createHash("sha256").update(page).digest("hex").slice(0, 10);

  mkdirSync("dist/widgets", { recursive: true });
  for (const screen of SCREENS) writeFileSync(`dist/widgets/${screen}.html`, page.replace(SCREEN_MARKER, screen));
  writeFileSync(
    "dist/widgets.generated.ts",
    [
      '// Written by "npm run build:widgets". Do not edit it: change widgets/ and build again.',
      `export const WIDGET_BUILD = ${JSON.stringify(id)};`,
      `export const SCREEN_MARKER = ${JSON.stringify(SCREEN_MARKER)};`,
      `export const WIDGET_PAGE = ${JSON.stringify(page)};`,
      "",
    ].join("\n"),
  );

  return { id, bytes: Buffer.byteLength(page) };
}
