#!/usr/bin/env node
// Vendor the built @axiorank/coding-guard CLI into bin/guard.mjs so the Grok plugin is
// self-contained (blocks offline with just `node`, no npm fetch at hook time). Run after
// building coding-guard: `node scripts/sync-binary.mjs`.
//
// The built CLI is a single self-contained ESM file (detectors bundled via tsup
// noExternal). Keep this in sync on every coding-guard release; the vendored binary is
// committed. The plugin is laid out flat at the repo root (Grok loads the repo root as
// the plugin), so the binary lands at ./bin/guard.mjs.
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, "..");
const src = join(pkgRoot, "..", "coding-guard", "dist", "cli.js");
const destDir = join(pkgRoot, "bin");
const dest = join(destDir, "guard.mjs");

mkdirSync(destDir, { recursive: true });
copyFileSync(src, dest);

const head = readFileSync(dest, "utf8").slice(0, 200);
if (!head.includes("#!/usr/bin/env node")) {
  console.error("warning: vendored binary missing the node shebang");
}
console.log(`vendored ${src} -> ${dest}`);
