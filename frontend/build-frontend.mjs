// Frontend build for the Vercel deployment of Mushtaq & Sons Spin & Win.
//
// This is a plain Bun.build script — NOT the web-artifact SDK's
// buildClient() (that one is guarded: it only runs inside the artifact
// pipeline, and this frontend is not the artifact). It bundles the
// React client in client/src to client/dist with the same production
// settings the artifact build used: minified, NODE_ENV=production,
// hashed asset names under assets/, Tailwind via bun-plugin-tailwind.
//
// Run from this folder:  bun ./build-frontend.mjs
// Then copy client/dist/index.html, client/dist/admin.html and the
// new hashed assets/index-*.js + assets/index-*.css into ../public/
// (product JPGs are content-hashed, so unchanged photos keep their
// names — only copy what changed).
//
// Two pages ship from the one dist folder:
//   index.html — the player game page
//   admin.html — the standalone owner admin page (never linked from
//                the player page; same actions, same database)
// The platform stages exactly ONE JS bundle, so admin.html is
// generated from index.html here: same bundle and stylesheet, the
// admin title, and a `data-admin-page` marker on the root element —
// src/main.tsx renders the admin page when it sees that marker.

import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import tailwindPlugin from "bun-plugin-tailwind";

const ENTRY = "./client/index.html";
const OUTDIR = "./client/dist";

const result = await Bun.build({
  entrypoints: [ENTRY],
  outdir: OUTDIR,
  minify: true,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __HATCH_SPACE_PLATFORM_VERSION__: JSON.stringify(31),
  },
  naming: {
    asset: "assets/[name]-[hash].[ext]",
    chunk: "assets/[name]-[hash].[ext]",
    entry: "[name].[ext]",
  },
  plugins: [tailwindPlugin],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error("frontend build failed; see logged diagnostics");
}

// Bun writes imported assets to `assets/<name>-<hash>.<ext>` but emits
// the JS/CSS import URL as a bare `./<name>-<hash>.<ext>` — without the
// `assets/` prefix. Re-prefix only the bare imported-asset URLs to
// `./assets/...` (idempotent: `./assets/<f>` does not contain `./<f>`).
const assetFiles = result.outputs
  .filter((output) => output.kind === "asset")
  .map((output) => basename(output.path));
for (const output of result.outputs) {
  if (!/\.(js|css|html)$/.test(output.path)) continue;
  let text = await output.text();
  let changed = false;
  for (const name of assetFiles) {
    const bare = `./${name}`;
    if (text.includes(bare)) {
      text = text.split(bare).join(`./assets/${name}`);
      changed = true;
    }
  }
  if (changed) await Bun.write(output.path, text);
}

const indexHtml = await readFile("./client/dist/index.html", "utf8");
const adminHtml = indexHtml
  .replace(
    /<title>.*?<\/title>/,
    "<title>Owner Admin — Mushtaq &amp; Sons Spin &amp; Win</title>",
  )
  .replace(
    'data-generated-space-root=""',
    'data-generated-space-root="" data-admin-page="true"',
  );
if (adminHtml === indexHtml || !adminHtml.includes('data-admin-page="true"')) {
  throw new Error("admin.html generation failed: marker or title not applied");
}
await writeFile("./client/dist/admin.html", adminHtml);
console.log("frontend build OK -> client/dist (index.html + admin.html)");
