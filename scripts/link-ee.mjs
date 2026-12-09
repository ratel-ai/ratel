#!/usr/bin/env node
// An edition is a folder of modules that the app builds with (ADR-0021). RATEL_EDITION_DIR names
// it: an absolute path, or one relative to web/. With the variable unset, the legacy folder
// ee/src is the edition when it holds routes. With neither, the repository is the open-source
// edition. The folder's contract is in web/src/lib/composition/README.md.
//
// The modules of the edition stay where they are: the build reads them through the
// `#ee-composition` alias (web/next.config.ts). This script places the few things Next.js reads
// only from the app's own tree. All of them are generated and gitignored.
//
// Routes: Next.js only routes files under app/, so the route stubs of the edition (src/routes)
// are copied into app/(ee). Copied, not symlinked: `next build` follows a symlinked route
// directory but `next dev` does not discover routes inside one. The stubs are one-line
// re-exports, so a copy costs nothing.
//
// The proxy: Next.js only reads it from web/src/proxy.ts, and the open-source edition must not
// have one.
//
// Static files: Next.js serves only web/public, so the files of the edition's src/public are
// copied there, beside the app's own. Real files, not links: the image copies web/public on its
// own, and a link out of the app would not survive it. The placed paths are listed in
// web/.ee-public.json so they can be removed without the edition. A file the app ships itself is
// never replaced.
//
// Tailwind sources: web/src/app/edition-sources.css, which globals.css imports. It names the
// edition's src folder, because Tailwind does not scan a folder outside the app unless told.
// Every run writes it; with no edition it names nothing.
//
//   node scripts/link-ee.mjs           install the edition's files; fails if there is no edition
//   node scripts/link-ee.mjs --auto    install them if there is an edition, remove them otherwise.
//                                      Runs before every dev and build, and refreshes the git
//                                      hooks when the edition ships an installer. It fails only
//                                      when RATEL_EDITION_DIR names something that is not a folder
//   node scripts/link-ee.mjs --unlink  remove them, back to the open-source tree

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEB = join(ROOT, "web");
// The fallback when RATEL_EDITION_DIR is unset: an edition checked out inside this repository.
const LEGACY_EDITION = join(ROOT, "ee", "src");
// Generated and gitignored: nothing tracked ever lives here.
const TARGET = join(WEB, "src", "app", "(ee)");
const PROXY_TARGET = join(WEB, "src", "proxy.ts");
const PUBLIC_TARGET = join(WEB, "public");
// Outside public/, so it is never served.
const PUBLIC_PLACED = join(WEB, ".ee-public.json");
const SOURCES_TARGET = join(WEB, "src", "app", "edition-sources.css");

/** The edition folder, or null for the open-source tree. Exits when the variable names no folder. */
const findEdition = () => {
  const named = process.env.RATEL_EDITION_DIR;
  if (!named) return existsSync(join(LEGACY_EDITION, "src", "routes")) ? LEGACY_EDITION : null;
  const folder = resolve(WEB, named);
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`RATEL_EDITION_DIR is not a folder: ${folder}`);
    process.exit(1);
  }
  return folder;
};

/** Every file under a folder, as paths relative to it. */
const filesUnder = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => relative(folder, join(d.parentPath, d.name)));

const removePublic = () => {
  if (!existsSync(PUBLIC_PLACED)) return;
  for (const file of JSON.parse(readFileSync(PUBLIC_PLACED, "utf8"))) {
    rmSync(join(PUBLIC_TARGET, file), { force: true });
    // Drop the folders the placed file leaves empty, up to public/ itself.
    for (let dir = dirname(file); dir !== "."; dir = dirname(dir)) {
      const full = join(PUBLIC_TARGET, dir);
      if (!existsSync(full) || readdirSync(full).length) break;
      rmdirSync(full);
    }
  }
  rmSync(PUBLIC_PLACED, { force: true });
};

const installPublic = (source) => {
  if (!existsSync(source)) return;
  const placed = [];
  for (const file of filesUnder(source)) {
    const to = join(PUBLIC_TARGET, file);
    if (existsSync(to)) {
      console.warn(`kept web/public/${file.split(sep).join("/")}: the app ships its own`);
      continue;
    }
    mkdirSync(dirname(to), { recursive: true });
    cpSync(join(source, file), to);
    placed.push(file);
  }
  if (placed.length) writeFileSync(PUBLIC_PLACED, `${JSON.stringify(placed, null, 2)}\n`);
};

/** Always written: globals.css imports it. `modules` is the edition's src folder, or null. */
const writeSources = (modules) => {
  const lines = ["/* Generated by scripts/link-ee.mjs: the folders of the edition that Tailwind scans. */"];
  if (modules) {
    const named = relative(dirname(SOURCES_TARGET), modules).split(sep).join(posix.sep);
    lines.push(`@source "${named}";`);
  }
  mkdirSync(dirname(SOURCES_TARGET), { recursive: true });
  writeFileSync(SOURCES_TARGET, `${lines.join("\n")}\n`);
};

const remove = () => {
  rmSync(TARGET, { recursive: true, force: true });
  rmSync(PROXY_TARGET, { force: true });
  removePublic();
  writeSources(null);
};

const install = (edition) => {
  remove();
  const modules = join(edition, "src");
  const routes = join(modules, "routes");
  const proxy = join(modules, "proxy.ts");
  if (existsSync(routes)) cpSync(routes, TARGET, { recursive: true });
  if (existsSync(proxy)) cpSync(proxy, PROXY_TARGET);
  installPublic(join(modules, "public"));
  writeSources(modules);
};

/** Best effort: a failure warns, and dev and build go on. */
const installHooks = (edition) => {
  const installer = join(edition, "scripts", "install-hooks.sh");
  if (!existsSync(installer)) return;
  const run = spawnSync("sh", [installer], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "inherit"],
    timeout: 15_000,
  });
  if (run.status !== 0) {
    console.warn(`could not install the git hooks: ${run.error?.message ?? `exit ${run.status}`}`);
  }
};

const mode = process.argv[2] ?? "--link";

if (mode === "--auto") {
  const edition = findEdition();
  if (edition) {
    install(edition);
    installHooks(edition);
  } else {
    remove();
  }
} else if (mode === "--unlink") {
  remove();
  console.log("edition files removed: open-source tree");
} else if (mode === "--link") {
  // Fail fast: a missing edition must stop here, not surface later as a missing route.
  const edition = findEdition();
  if (!edition) {
    console.error(
      `no edition folder: set RATEL_EDITION_DIR, or check the edition out at ${relative(ROOT, LEGACY_EDITION)}`,
    );
    process.exit(1);
  }
  install(edition);
  console.log(`installed the edition files from ${edition}`);
} else {
  console.error(`unknown option ${mode}; use --link, --auto or --unlink`);
  process.exit(1);
}
