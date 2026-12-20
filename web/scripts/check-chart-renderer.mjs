// The renderer of the Slack chart of an alert (lib/views/alerts/chart.ts) in a build output: from
// FOLDER (the server's folder of `.next/standalone`, or web/), it loads `@resvg/resvg-js` as the
// server does (Turbopack's hashed copy in `.next/node_modules` for an external package, else
// FOLDER's own node_modules), and draws a text with the Geist files at
// FOLDER/../packages/brand/assets/fonts. A missing native addon or font shows only here.
// Exit 0 and one "chart renderer ok" line, or exit 1 with the reason.
//
//   node web/scripts/check-chart-renderer.mjs web/.next/standalone/web
//
// The Dockerfile runs it in the runtime image, so an image that cannot draw a chart fails its build.
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const SCOPE = "@resvg";
const NAME = "resvg-js";
const FONTS = ["Geist-Regular.ttf", "Geist-SemiBold.ttf"];

const folder = resolve(process.argv[2] ?? ".");
const require = createRequire(join(folder, "package.json"));
const fontFiles = FONTS.map((file) =>
  join(folder, "..", "packages", "brand", "assets", "fonts", file),
);

const missing = fontFiles.find((file) => !existsSync(file));
if (missing) fail(`no font file ${missing}`);

let path;
try {
  path = serverCopy() ?? require.resolve(`${SCOPE}/${NAME}`);
} catch {
  fail(`${SCOPE}/${NAME} is not installed under ${folder}`);
}

try {
  const { Resvg } = require(path);
  const draw = (text) =>
    new Resvg(
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><rect width="100%" height="100%" fill="#fff"/><text x="4" y="28" font-family="Geist" font-size="20">${text}</text></svg>`,
      { font: { loadSystemFonts: false, fontFiles, defaultFontFamily: "Geist" } },
    )
      .render()
      .asPng();
  const png = draw("Threshold 50%");
  if (Buffer.compare(png, draw("")) === 0) fail("the text draws nothing: the fonts did not load");
  process.stdout.write(`chart renderer ok: ${png.length} bytes of PNG with text\n`);
} catch (error) {
  fail(
    `${SCOPE}/${NAME} does not render: ${error instanceof Error ? error.message : String(error)}`,
  );
}

/** Turbopack's copy for the server chunks: `.next/node_modules/@resvg/resvg-js-<hash>`. */
function serverCopy() {
  const scope = join(folder, ".next", "node_modules", SCOPE);
  let names;
  try {
    names = readdirSync(scope);
  } catch {
    return undefined;
  }
  const name = names.find((entry) => entry === NAME || entry.startsWith(`${NAME}-`));
  return name ? join(scope, name) : undefined;
}

function fail(reason) {
  process.stderr.write(`chart renderer check failed: ${reason}\n`);
  process.exit(1);
}
