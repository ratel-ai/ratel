import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

let root;
const script = new URL("./link-ee.mjs", import.meta.url).pathname;
// The edition folder of a test, outside `root`; null leaves RATEL_EDITION_DIR unset.
let edition = null;
const env = () => {
  const { RATEL_EDITION_DIR: _, ...rest } = process.env;
  return edition ? { ...rest, RATEL_EDITION_DIR: edition } : rest;
};
const link = (mode) =>
  execFileSync("node", [join(root, "scripts/link-ee.mjs"), mode], { stdio: "pipe", env: env() });
const proxy = () => join(root, "web/src/proxy.ts");
const route = () => join(root, "web/src/app/(ee)/admin/page.tsx");

function checkout() {
  mkdirSync(join(root, "ee/src/src/routes/admin"), { recursive: true });
  writeFileSync(join(root, "ee/src/src/routes/admin/page.tsx"), "export {};\n");
  writeFileSync(join(root, "ee/src/src/proxy.ts"), "// the stub\n");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "link-ee-"));
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "web/src/app"), { recursive: true });
  copyFileSync(script, join(root, "scripts/link-ee.mjs"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (edition) rmSync(edition, { recursive: true, force: true });
  edition = null;
});

test("--auto installs the routes and the proxy stub from a checkout", () => {
  checkout();
  link("--auto");
  assert.ok(existsSync(route()));
  assert.equal(readFileSync(proxy(), "utf8"), "// the stub\n");
});

test("--auto with no checkout removes both, back to the open-source tree", () => {
  checkout();
  link("--auto");
  rmSync(join(root, "ee"), { recursive: true });
  link("--auto");
  assert.equal(existsSync(route()), false);
  assert.equal(existsSync(proxy()), false);
});

test("--unlink removes the proxy stub", () => {
  checkout();
  link("--link");
  link("--unlink");
  assert.equal(existsSync(proxy()), false);
});

test("a checkout with no proxy stub installs none", () => {
  checkout();
  rmSync(join(root, "ee/src/src/proxy.ts"));
  link("--auto");
  assert.ok(existsSync(route()));
  assert.equal(existsSync(proxy()), false);
});

const placed = () => join(root, "web/public/email/mark.png");
const corePublic = () => join(root, "web/public/icon.png");

function publicFiles() {
  mkdirSync(join(root, "ee/src/src/public/email"), { recursive: true });
  writeFileSync(join(root, "ee/src/src/public/email/mark.png"), "edition mark");
  mkdirSync(join(root, "web/public"), { recursive: true });
  writeFileSync(corePublic(), "core icon");
}

test("--auto places the edition's public files as real files beside the app's own", () => {
  checkout();
  publicFiles();
  link("--auto");
  assert.equal(readFileSync(placed(), "utf8"), "edition mark");
  // A copy, not a link: the standalone image copies web/public on its own.
  assert.equal(lstatSync(placed()).isSymbolicLink(), false);
  assert.equal(readFileSync(corePublic(), "utf8"), "core icon");
});

test("an edition file removed from the checkout goes from the app at the next run", () => {
  checkout();
  publicFiles();
  link("--auto");
  rmSync(join(root, "ee/src/src/public/email/mark.png"));
  link("--auto");
  assert.equal(existsSync(placed()), false);
  assert.equal(existsSync(join(root, "web/public/email")), false);
});

const placedGone = () => {
  assert.equal(existsSync(placed()), false);
  assert.equal(existsSync(join(root, "web/public/email")), false);
  assert.equal(readFileSync(corePublic(), "utf8"), "core icon");
};

test("--auto with no checkout removes the placed files and keeps the app's own", () => {
  checkout();
  publicFiles();
  link("--auto");
  rmSync(join(root, "ee"), { recursive: true });
  link("--auto");
  placedGone();
});

test("--unlink removes the placed files and keeps the app's own", () => {
  checkout();
  publicFiles();
  link("--link");
  link("--unlink");
  placedGone();
});

test("an edition file never replaces one the app ships", () => {
  checkout();
  publicFiles();
  writeFileSync(join(root, "ee/src/src/public/icon.png"), "edition icon");
  link("--auto");
  assert.equal(readFileSync(corePublic(), "utf8"), "core icon");
  assert.equal(readFileSync(placed(), "utf8"), "edition mark");
  link("--unlink");
  assert.equal(readFileSync(corePublic(), "utf8"), "core icon");
});

test("with no edition, nothing is placed", () => {
  mkdirSync(join(root, "web/public"), { recursive: true });
  writeFileSync(corePublic(), "core icon");
  link("--auto");
  assert.deepEqual(readdirSync(join(root, "web/public")), ["icon.png"]);
  assert.deepEqual(readdirSync(join(root, "web")).sort(), ["public", "src"]);
  assert.deepEqual(readdirSync(join(root, "web/src")), ["app"]);
});

const runAuto = () =>
  spawnSync("node", [join(root, "scripts/link-ee.mjs"), "--auto"], { encoding: "utf8", env: env() });

function installer(body) {
  mkdirSync(join(root, "ee/src/scripts"), { recursive: true });
  writeFileSync(join(root, "ee/src/scripts/install-hooks.sh"), body);
}

test("--auto runs the checkout's hook installer from the repository root", () => {
  checkout();
  installer("pwd -P > installed-from\n");
  link("--auto");
  assert.equal(readFileSync(join(root, "installed-from"), "utf8").trim(), realpathSync(root));
});

test("a hook installer that fails warns, and the routes are still installed", () => {
  checkout();
  installer("echo 'no git here' >&2\nexit 3\n");
  const run = runAuto();
  assert.equal(run.status, 0);
  assert.match(run.stderr, /no git here/);
  assert.match(run.stderr, /could not install the git hooks/);
  assert.ok(existsSync(route()));
});

test("a checkout with no hook installer prints nothing", () => {
  checkout();
  const run = runAuto();
  assert.equal(run.status, 0);
  assert.equal(run.stdout + run.stderr, "");
});

test("the files placed in this repository are git-ignored", () => {
  const repo = new URL("..", import.meta.url).pathname;
  for (const file of [
    "web/public/email/ratel-mark.png",
    "web/.ee-public.json",
    "web/src/app/edition-sources.css",
  ]) {
    const out = execFileSync("git", ["check-ignore", "--no-index", file], { cwd: repo, encoding: "utf8" });
    assert.equal(out.trim(), file);
  }
});

// An edition folder named by RATEL_EDITION_DIR, anywhere on the disk.

const sources = () => readFileSync(join(root, "web/src/app/edition-sources.css"), "utf8");

function editionFolder() {
  edition = mkdtempSync(join(tmpdir(), "edition-"));
  mkdirSync(join(edition, "src/routes/admin"), { recursive: true });
  writeFileSync(join(edition, "src/routes/admin/page.tsx"), "export {};\n");
  writeFileSync(join(edition, "src/proxy.ts"), "// the edition's proxy\n");
  mkdirSync(join(edition, "src/public/email"), { recursive: true });
  writeFileSync(join(edition, "src/public/email/mark.png"), "edition mark");
}

test("--auto installs the routes, the proxy and the public files from RATEL_EDITION_DIR", () => {
  editionFolder();
  link("--auto");
  assert.ok(existsSync(route()));
  assert.equal(readFileSync(proxy(), "utf8"), "// the edition's proxy\n");
  assert.equal(readFileSync(placed(), "utf8"), "edition mark");
});

test("RATEL_EDITION_DIR wins over the legacy folder", () => {
  checkout();
  editionFolder();
  link("--auto");
  assert.equal(readFileSync(proxy(), "utf8"), "// the edition's proxy\n");
});

test("a relative RATEL_EDITION_DIR is read from web/", () => {
  editionFolder();
  edition = relative(join(realpathSync(root), "web"), realpathSync(edition));
  link("--auto");
  assert.ok(existsSync(route()));
  edition = null;
});

test("an edition folder with no routes still installs its proxy", () => {
  editionFolder();
  rmSync(join(edition, "src/routes"), { recursive: true });
  link("--auto");
  assert.equal(existsSync(route()), false);
  assert.equal(readFileSync(proxy(), "utf8"), "// the edition's proxy\n");
});

test("a RATEL_EDITION_DIR that is not a folder fails, in --auto too", () => {
  edition = join(tmpdir(), "edition-that-is-not-there");
  const run = runAuto();
  edition = null;
  assert.equal(run.status, 1);
  assert.match(run.stderr, /RATEL_EDITION_DIR/);
});

test("--unlink removes what RATEL_EDITION_DIR installed", () => {
  editionFolder();
  link("--link");
  link("--unlink");
  assert.equal(existsSync(route()), false);
  assert.equal(existsSync(proxy()), false);
  assert.equal(existsSync(placed()), false);
});

test("--auto runs the hook installer of RATEL_EDITION_DIR from the repository root", () => {
  editionFolder();
  mkdirSync(join(edition, "scripts"));
  writeFileSync(join(edition, "scripts/install-hooks.sh"), "pwd -P > installed-from\n");
  link("--auto");
  assert.equal(readFileSync(join(root, "installed-from"), "utf8").trim(), realpathSync(root));
});

test("the Tailwind sources file names the modules of RATEL_EDITION_DIR", () => {
  editionFolder();
  link("--auto");
  const [, named] = sources().match(/^@source "(.+)";$/m);
  assert.equal(realpathSync(join(root, "web/src/app", named)), realpathSync(join(edition, "src")));
});

test("the Tailwind sources file names the modules of the legacy folder", () => {
  checkout();
  link("--auto");
  assert.match(sources(), /^@source "\.\.\/\.\.\/\.\.\/ee\/src\/src";$/m);
});

test("with no edition, the Tailwind sources file is written and names nothing", () => {
  link("--auto");
  assert.doesNotMatch(sources(), /@source/);
});

test("--unlink leaves a Tailwind sources file that names nothing", () => {
  editionFolder();
  link("--link");
  link("--unlink");
  assert.doesNotMatch(sources(), /@source/);
});
