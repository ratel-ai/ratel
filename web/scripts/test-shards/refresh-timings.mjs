/**
 * Write `timings.json` from the logs of finished CI runs, with the GitHub CLI:
 *
 *   pnpm --filter @ratel/platform test:timings <run id> [<run id> …]
 *
 * Give three or more runs: a file gets the median of its times, because one runner can be half as
 * fast as the next. Run it when the shards of `platform-test` drift apart.
 */
import { execFileSync } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { median } from "./plan.mjs";

const TIMINGS = fileURLToPath(new URL("./timings.json", import.meta.url));

function main(runs) {
  if (runs.length === 0 || runs.some((run) => !/^\d+$/.test(run))) {
    throw new Error("usage: refresh-timings.mjs <run id> [<run id> …]");
  }
  const times = mergeTimes(runs.map(timesOfRun));
  writeFileSync(TIMINGS, `${JSON.stringify(times, null, 2)}\n`);
  console.log(`${Object.keys(times).length} files from ${runs.length} runs: ${TIMINGS}`);
}

/** The seconds of each test file that the log of one shard names. */
export function parseTimes(log) {
  const lines = log.matchAll(/\[test-shards\] time (?:unit|isolated) ([\d.]+) (\S+)$/gm);
  return Object.fromEntries([...lines].map(([, seconds, file]) => [file, Number(seconds)]));
}

/** The median of each file over the runs, rounded, in the order of the file names. */
export function mergeTimes(runs) {
  const files = [...new Set(runs.flatMap((times) => Object.keys(times)))].sort();
  return Object.fromEntries(
    files.map((file) => {
      const known = runs.map((times) => times[file]).filter((time) => time !== undefined);
      return [file, Number(median(known).toFixed(2))];
    }),
  );
}

function timesOfRun(run) {
  const { jobs } = JSON.parse(
    gh("api", `repos/{owner}/{repo}/actions/runs/${run}/jobs?per_page=100`),
  );
  const shards = jobs.filter(({ name }) => name.startsWith("platform-test ("));
  const unfinished = shards.filter(({ conclusion }) => conclusion !== "success");
  if (shards.length === 0 || unfinished.length > 0) {
    throw new Error(`run ${run} has no times for each shard: every platform-test job must pass`);
  }
  const times = shards.map(({ id }) => parseTimes(gh("run", "view", "--job", id, "--log")));
  if (times.some((shard) => Object.keys(shard).length === 0)) {
    throw new Error(`run ${run} has a shard without times: its commit is older than this runner`);
  }
  return Object.assign({}, ...times);
}

function gh(...args) {
  return execFileSync("gh", args.map(String), { encoding: "utf8", maxBuffer: 2 ** 28 });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`[test-shards] ${error.message}`);
    process.exitCode = 1;
  }
}
