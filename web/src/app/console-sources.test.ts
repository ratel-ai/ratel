import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import postcss from "postcss";

/** What the console's stylesheet scans (postcss-console-sources.cjs) and imports (ADR-0022). */
const WEB = path.join(import.meta.dirname, "..", "..");
const PLUGIN = path.join(WEB, "postcss-console-sources.cjs");

test("Next loads the console-sources plugin before Tailwind", async () => {
  const { default: config } = (await import(path.join(WEB, "postcss.config.mjs"))) as {
    default: { plugins: Record<string, object> };
  };
  assert.deepEqual(Object.keys(config.plugins), [PLUGIN, "@tailwindcss/postcss"]);
});

// The tests compile app/globals.css with no step before them. An import of a file that a script
// writes breaks each test run on a fresh checkout.
test("globals.css imports only files that git tracks", () => {
  const app = path.join(WEB, "src", "app");
  const css = readFileSync(path.join(app, "globals.css"), "utf8");
  const local = [...css.matchAll(/@import\s+"(\.[^"]+)"/g)].map((match) => match[1] ?? "");
  assert.ok(local.length > 0);
  for (const file of local) {
    const tracked = spawnSync("git", ["ls-files", "--error-unmatch", file], { cwd: app });
    assert.equal(tracked.status, 0, `${file} is not tracked`);
  }
});

test("with no edition, the console scans no folder outside the app", async (t) => {
  const root = emptyRepository(t);
  assert.deepEqual(await consoleSourceRules(path.join(root, "web"), undefined), []);
});

test("the console scans the modules of the folder RATEL_EDITION_DIR names", async (t) => {
  const root = emptyRepository(t);
  const edition = emptyRepository(t);
  const app = path.join(root, "web", "src", "app");
  for (const named of [edition, path.relative(path.join(root, "web"), edition)]) {
    const [source] = await consoleSourceRules(path.join(root, "web"), named);
    assert.equal(path.resolve(app, JSON.parse(source ?? "null")), path.join(edition, "src"));
  }
});

test("the console scans the whole legacy folder when the variable is unset", async (t) => {
  const root = emptyRepository(t);
  mkdirSync(path.join(root, "ee", "src"), { recursive: true });
  const rules = await consoleSourceRules(path.join(root, "web"), undefined);
  assert.deepEqual(rules, ['"../../../ee/src"']);
});

// In a process of its own: Tailwind keeps one compiler per stylesheet in a process.
test("a class that only the edition folder names is in the console's CSS", (t) => {
  const edition = emptyRepository(t);
  mkdirSync(path.join(edition, "src"));
  writeFileSync(path.join(edition, "src", "tone.ts"), 'export const tone = "text-[#fe11ed]";\n');
  const compile = `
    import { readFileSync } from "node:fs";
    import { createRequire } from "node:module";
    import postcss from "postcss";
    import tailwind from "@tailwindcss/postcss";
    const [web, from] = process.argv.slice(1);
    const plugin = createRequire(import.meta.url)(web + "/postcss-console-sources.cjs");
    const { css } = await postcss([plugin(), tailwind({ base: web })]).process(
      readFileSync(from, "utf8"), { from });
    process.stdout.write(css);
  `;
  const run = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", compile, WEB, path.join(WEB, "src", "app", "globals.css")],
    {
      cwd: WEB,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, RATEL_EDITION_DIR: edition },
    },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.stdout.includes("#fe11ed"));
});

/** The at-rules that the console-sources plugin adds for an app at `web`, with this environment. */
async function consoleSourceRules(web: string, editionDir: string | undefined): Promise<string[]> {
  const plugin = createRequire(import.meta.url)(PLUGIN) as () => postcss.Plugin;
  const before = process.env.RATEL_EDITION_DIR;
  if (editionDir === undefined) delete process.env.RATEL_EDITION_DIR;
  else process.env.RATEL_EDITION_DIR = editionDir;
  try {
    const from = path.join(web, "src", "app", "globals.css");
    const result = await postcss([plugin()]).process("a{}", { from });
    const rules: string[] = [];
    result.root.walkAtRules("source", (rule) => void rules.push(rule.params));
    return rules;
  } finally {
    if (before === undefined) delete process.env.RATEL_EDITION_DIR;
    else process.env.RATEL_EDITION_DIR = before;
  }
}

/** An empty repository in a temporary folder: `web/src/app` and nothing else. */
function emptyRepository(t: { after: (fn: () => void) => void }): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "console-sources-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "web", "src", "app"), { recursive: true });
  return root;
}
