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

/** An edition folder named by RATEL_EDITION_DIR, anywhere on the disk. */
function checkout() {
  edition = mkdtempSync(join(tmpdir(), "edition-"));
  mkdirSync(join(edition, "src/routes/admin"), { recursive: true });
  writeFileSync(join(edition, "src/routes/admin/page.tsx"), "export {};\n");
  writeFileSync(join(edition, "src/proxy.ts"), "// the stub\n");
}

/** Back to a tree with no edition: the folder goes and the variable is unset. */
function removeCheckout() {
  rmSync(edition, { recursive: true });
  edition = null;
}

const runAuto = () =>
  spawnSync("node", [join(root, "scripts/link-ee.mjs"), "--auto"], { encoding: "utf8", env: env() });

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
  removeCheckout();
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
  rmSync(join(edition, "src/proxy.ts"));
  link("--auto");
  assert.ok(existsSync(route()));
  assert.equal(existsSync(proxy()), false);
});

const placed = () => join(root, "web/public/email/mark.png");
const corePublic = () => join(root, "web/public/icon.png");

function publicFiles() {
  mkdirSync(join(edition, "src/public/email"), { recursive: true });
  writeFileSync(join(edition, "src/public/email/mark.png"), "edition mark");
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
  rmSync(join(edition, "src/public/email/mark.png"));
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
  removeCheckout();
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
  writeFileSync(join(edition, "src/public/icon.png"), "edition icon");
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

test("the files placed in this repository are git-ignored", () => {
  const repo = new URL("..", import.meta.url).pathname;
  for (const file of ["web/public/email/ratel-mark.png", "web/.ee-public.json"]) {
    const out = execFileSync("git", ["check-ignore", "--no-index", file], { cwd: repo, encoding: "utf8" });
    assert.equal(out.trim(), file);
  }
});

test("a relative RATEL_EDITION_DIR is read from web/", () => {
  checkout();
  edition = relative(join(realpathSync(root), "web"), realpathSync(edition));
  link("--auto");
  assert.ok(existsSync(route()));
  edition = null;
});

test("an edition folder with no routes still installs its proxy", () => {
  checkout();
  rmSync(join(edition, "src/routes"), { recursive: true });
  link("--auto");
  assert.equal(existsSync(route()), false);
  assert.equal(readFileSync(proxy(), "utf8"), "// the stub\n");
});

test("a RATEL_EDITION_DIR that is not a folder fails, in --auto too", () => {
  edition = join(tmpdir(), "edition-that-is-not-there");
  const run = runAuto();
  edition = null;
  assert.equal(run.status, 1);
  assert.match(run.stderr, /RATEL_EDITION_DIR/);
});

test("--link with RATEL_EDITION_DIR unset fails: no folder of this repository is an edition", () => {
  mkdirSync(join(root, "ee/routes"), { recursive: true });
  const run = spawnSync("node", [join(root, "scripts/link-ee.mjs"), "--link"], {
    encoding: "utf8",
    env: env(),
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /set RATEL_EDITION_DIR/);
});

test("--unlink removes what RATEL_EDITION_DIR installed", () => {
  checkout();
  publicFiles();
  link("--link");
  link("--unlink");
  assert.equal(existsSync(route()), false);
  assert.equal(existsSync(proxy()), false);
  assert.equal(existsSync(placed()), false);
});
