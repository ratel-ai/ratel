// CommonJS on purpose: Next loads PostCSS plugins with require().
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { existsSync } = require("node:fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("node:path");

/**
 * Adds the edition folder (ADR-0022) to the folders that the console's stylesheet scans for
 * Tailwind classes, for Next's build of app/globals.css alone, ahead of @tailwindcss/postcss.
 *
 * The folder is outside the app, so Tailwind skips it unless named. Here and not in globals.css,
 * because the folder comes from the environment, and globals.css must compile with no step before it.
 */
const consoleSources = () => ({
  postcssPlugin: "ratel-console-sources",
  Once(root, { result, AtRule }) {
    const from = result.opts.from ?? "";
    if (!from.endsWith(path.join("app", "globals.css"))) return;
    const app = path.dirname(from);
    const edition = editionSource(path.join(app, "..", ".."));
    if (!edition) return;
    const named = path.relative(app, edition).split(path.sep).join("/");
    root.append(new AtRule({ name: "source", params: JSON.stringify(named) }));
  },
});
consoleSources.postcss = true;

module.exports = consoleSources;

/**
 * The folder of the edition that holds class names, or null with no edition:
 * the `src` of the folder that RATEL_EDITION_DIR names (absolute, or relative
 * to web/). With the variable unset, the whole legacy folder when it is there.
 */
function editionSource(web) {
  const named = process.env.RATEL_EDITION_DIR;
  if (named) return path.join(path.resolve(web, named), "src");
  const legacy = path.join(web, "..", "ee", "src");
  return existsSync(legacy) ? legacy : null;
}
