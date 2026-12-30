#!/usr/bin/env node
// Bundles eval.ts, with the app code that it imports, into a folder that needs no node_modules:
// node bundle.mjs <outdir>. Run it on the platform of the image: it takes the native addons that
// are installed here.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const outdir = process.argv[2];
if (!outdir) throw new Error("Give the folder of the bundle.");

await build({
  entryPoints: [at("eval.ts")],
  outdir,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  tsconfig: at("../../tsconfig.json"),
  loader: { ".node": "copy" },
  banner: {
    js: [
      "import { createRequire as __createRequire } from 'node:module';",
      "import { dirname as __dirnameOf } from 'node:path';",
      "import { fileURLToPath as __pathOf } from 'node:url';",
      "const require = __createRequire(import.meta.url);",
      "const __filename = __pathOf(import.meta.url);",
      "const __dirname = __dirnameOf(__filename);",
    ].join("\n"),
  },
  logLevel: "error",
});

// The RQL parser: a worker thread loads this package from the working folder at run time
// (src/lib/synthesis/rql/adapters/parse-worker.ts).
await build({
  stdin: { contents: 'module.exports = require("pgsql-ast-parser");', resolveDir: at("../..") },
  outfile: join(outdir, "node_modules/pgsql-ast-parser/index.js"),
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  logLevel: "error",
});
