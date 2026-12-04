// Build, start and time a web/ tree for perf:baseline and perf:compare.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { config } from "dotenv";
import { perfDatabaseUrl } from "./database.mjs";
import { measureOnce, parsePerfLines } from "./measure.mjs";

/**
 * The environment a measured build and server run with: the perf database, the open-source
 * composition (PERF_COMPOSITION to change it), no cron ticks during the runs (an external
 * scheduler with a secret made for this run), and the `[perf]` line of each timing span.
 */
export function perfServerEnv(processEnv) {
  const env = webEnv(processEnv);
  return {
    ...env,
    DATABASE_URL: perfDatabaseUrl(env),
    RATEL_COMPOSITION: env.PERF_COMPOSITION ?? "",
    RATEL_CRON: "external",
    CRON_SECRET: randomBytes(24).toString("hex"),
    RATEL_PERF_LOG: "1",
    LOG_LEVEL: env.PERF_LOG_LEVEL ?? "warn",
    NEXT_TELEMETRY_DISABLED: "1",
    NODE_ENV: "production",
  };
}

/**
 * `pnpm build` in `web`, as the image builds it, without Next's own type check
 * (RATEL_PERF_BUILD=1, next.config.ts): `pnpm typecheck` and CI check the same code.
 */
export function buildWeb(web, env) {
  const result = spawnSync("pnpm", ["build"], {
    cwd: web,
    env: { ...env, RATEL_PERF_BUILD: "1" },
    stdio: "inherit",
  });
  if (result.status !== 0) throw new Error(`pnpm build failed in ${web}`);
}

/** `next start` on a free port; resolves once it answers. */
export async function startServer(web, env, { port = Number(env.PERF_PORT ?? 3210) } = {}) {
  let output = "";
  const child = spawn(
    "node",
    [join(web, "node_modules/next/dist/bin/next"), "start", "-p", String(port)],
    {
      cwd: web,
      env: { ...env, PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 180_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`the server exited:\n${output.slice(-2000)}`);
    try {
      await fetch(`${url}/`, { redirect: "manual" });
      break;
    } catch {
      if (Date.now() > deadline) {
        child.kill("SIGTERM");
        throw new Error(`the server did not answer on ${url}:\n${output.slice(-2000)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  return {
    url,
    output: () => output,
    async stop() {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
      if (child.exitCode === null) child.kill("SIGKILL");
    },
  };
}

/**
 * Each page once to warm up, then `runs` times; with a local `server`, the timing spans it
 * printed while it served that page.
 */
export async function measurePages(base, pages, { runs, cookie, server }) {
  const results = [];
  for (const page of pages) {
    const from = server?.output().length ?? 0;
    await measureOnce(`${base}${page.path}`, { cookie });
    const pageRuns = [];
    for (let i = 0; i < runs; i++)
      pageRuns.push(await measureOnce(`${base}${page.path}`, { cookie }));
    // A span's line is printed as it ends, which can trail the stream by a moment.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const spans = server ? parsePerfLines(server.output().slice(from)) : {};
    results.push({ page, runs: pageRuns, spans });
    process.stderr.write(
      `measured ${page.label}: ${pageRuns.map((run) => run.status).join(" ")}\n`,
    );
  }
  return results;
}

/** web/.env.local, then web/.env, as Next reads them; the process's own variables win. */
export function webEnv(processEnv) {
  const web = join(import.meta.dirname, "../..");
  const parsed = {};
  for (const file of [".env", ".env.local"])
    Object.assign(parsed, config({ path: join(web, file), processEnv: {}, quiet: true }).parsed);
  return { ...parsed, ...processEnv };
}
