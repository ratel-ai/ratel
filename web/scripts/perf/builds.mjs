// The production builds the perf scripts time, kept to be used again: one git worktree per pair of
// commits (ratel, and ratel-platform at ee/src for the Cloud edition) under
// web/.perf/builds/<ratel sha>-<ee sha|oss>, installed and built once. perf:compare's base, built
// for one compare, serves the next compare with the same base, and perf:baseline reuses the build
// of a clean checkout. `--rebuild` builds again; at most KEEP_BUILDS are kept, the least recently
// used removed first.
//
// The builds skip Next's own type check (RATEL_PERF_BUILD=1, next.config.ts): on a busy machine
// it is most of a build, and `pnpm typecheck` and CI check the same code. A ref from before that
// switch gets it added to its worktree's next.config.ts, which changes nothing else.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildWeb } from "./run.mjs";

/** How many builds the scripts keep. */
export const KEEP_BUILDS = 3;

/** Written in a build's folder once it is installed and built: a folder without it is unfinished. */
export const BUILT_MARKER = ".perf-build.json";

const SHA = /^[0-9a-f]{40}$/;

/** A build's folder name: the ratel commit, then the ratel-platform commit or `oss`. */
export function buildKey(sha, eeSha) {
  if (!SHA.test(sha)) throw new Error(`not a full commit: ${sha}`);
  if (eeSha != null && !SHA.test(eeSha))
    throw new Error(`not a full ratel-platform commit: ${eeSha}`);
  return `${sha}-${eeSha ?? "oss"}`;
}

/**
 * What to do for a build: `reuse` a finished one, `rebuild` (a kept folder that is unfinished,
 * or `--rebuild`), else `build`. `kept` lists the folders with `{ key, complete }`.
 */
export function buildChoice(key, kept, { rebuild = false } = {}) {
  const found = kept.find((build) => build.key === key);
  if (!found) return "build";
  return found.complete && !rebuild ? "reuse" : "rebuild";
}

/**
 * The kept builds to remove so that at most `keep` stay: never one in use, unfinished ones first,
 * then the least recently used. `kept` lists `{ key, complete, usedAt }`.
 */
export function buildsToRemove(kept, { keep = KEEP_BUILDS, inUse = [] } = {}) {
  const using = new Set(inUse);
  const room = Math.max(0, keep - kept.filter(({ key }) => using.has(key)).length);
  const others = kept
    .filter(({ key }) => !using.has(key))
    .sort((a, b) => Number(b.complete) - Number(a.complete) || b.usedAt - a.usedAt);
  return others.slice(room).map(({ key }) => key);
}

const SWITCH = `// Added by the perf scripts (web/scripts/perf/builds.mjs): their builds skip Next's type check.
if (process.env.RATEL_PERF_BUILD === "1")
  nextConfig.typescript = { ...nextConfig.typescript, ignoreBuildErrors: true };
`;

/**
 * A ref's next.config.ts with the perf build switch: as it is when the ref has it, else with the
 * switch before its `export default nextConfig;`. Null when there is no such line to put it before.
 */
export function withPerfBuildSwitch(source) {
  if (source.includes("RATEL_PERF_BUILD")) return source;
  const exported = "export default nextConfig;";
  const at = source.lastIndexOf(exported);
  if (at < 0) return null;
  return `${source.slice(0, at)}${SWITCH}\n${source.slice(at)}`;
}

/** The builds kept in `builds`, finished or not, with when each was last used. */
export function keptBuilds(builds) {
  if (!existsSync(builds)) return [];
  return readdirSync(builds, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => {
      const marker = join(builds, name, BUILT_MARKER);
      if (!existsSync(marker))
        return { key: name, complete: false, usedAt: statSync(join(builds, name)).mtimeMs };
      const { usedAt } = JSON.parse(readFileSync(marker, "utf8"));
      return { key: name, complete: true, usedAt };
    });
}

/**
 * The folder of a finished build of `sha` (with ratel-platform's `ee.sha` at ee/src): the kept
 * one, else a worktree made, installed and built now. `root` and `eeRepo` are the repositories to
 * make worktrees from; `env` the build's environment.
 */
export function keptBuild({ builds, root, eeRepo, sha, ee, env, rebuild = false, label = sha }) {
  const key = buildKey(sha, ee?.sha ?? null);
  const dir = join(builds, key);
  const choice = buildChoice(key, keptBuilds(builds), { rebuild });
  if (choice === "reuse") {
    process.stderr.write(`perf: reusing the build of ${label} (${key}), built before\n`);
    if (ee) migrateEe(dir, env);
    touch(dir, key);
    return { dir, key, reused: true };
  }
  if (choice === "rebuild") removeBuild(dir, { root, eeRepo });
  process.stderr.write(`perf: building ${label} (${key}) in ${dir}\n`);
  try {
    run("git", ["worktree", "add", "--detach", dir, sha], root);
    if (ee) run("git", ["worktree", "add", "--detach", join(dir, "ee/src"), ee.sha], eeRepo);
    const configFile = join(dir, "web/next.config.ts");
    const config = withPerfBuildSwitch(readFileSync(configFile, "utf8"));
    if (config === null)
      process.stderr.write(
        "perf: next.config.ts has no `export default nextConfig;`: type check kept\n",
      );
    else writeFileSync(configFile, config);
    run("pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], dir);
    if (ee) {
      run("node", ["scripts/link-ee.mjs"], dir);
      migrateEe(dir, env);
    }
    buildWeb(join(dir, "web"), env);
  } catch (error) {
    removeBuild(dir, { root, eeRepo });
    throw error;
  }
  touch(dir, key);
  return { dir, key, reused: false };
}

/** Removes the kept builds past KEEP_BUILDS, keeping those in `inUse`. */
export function pruneBuilds({ builds, root, eeRepo, inUse }) {
  for (const key of buildsToRemove(keptBuilds(builds), { inUse })) {
    process.stderr.write(`perf: removing the older build ${key}\n`);
    removeBuild(join(builds, key), { root, eeRepo });
  }
}

/** A build's worktrees (ratel-platform's first: it sits inside), then whatever is left of it. */
export function removeBuild(dir, { root, eeRepo }) {
  if (eeRepo && existsSync(join(dir, "ee/src")))
    spawnSync("git", ["worktree", "remove", "--force", join(dir, "ee/src")], {
      cwd: eeRepo,
      stdio: "ignore",
    });
  spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: root, stdio: "ignore" });
  rmSync(dir, { recursive: true, force: true });
  for (const repo of [root, eeRepo].filter(Boolean))
    spawnSync("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" });
}

/** ratel-platform's own tables: a Cloud server migrates only the core's at boot. */
function migrateEe(dir, env) {
  run("pnpm", ["exec", "tsx", "src/src/db/migrate-cli.ts"], join(dir, "ee"), env);
}

function touch(dir, key) {
  const marker = join(dir, BUILT_MARKER);
  const builtAt = existsSync(marker)
    ? JSON.parse(readFileSync(marker, "utf8")).builtAt
    : new Date().toISOString();
  writeFileSync(marker, `${JSON.stringify({ key, builtAt, usedAt: Date.now() })}\n`);
}

function run(command, args, cwd, runEnv = process.env) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: runEnv });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed in ${cwd}`);
}
