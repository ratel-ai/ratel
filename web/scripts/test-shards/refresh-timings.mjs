/**
 * Write `timings.json` from the logs of finished CI runs, with the GitHub CLI:
 *
 *   pnpm --filter @ratel/platform test:timings <run id> [<run id> …]
 *
 * Give three or more runs, from before and after a refresh: one runner can be half as fast as the
 * next. Run it when the shards of `platform-test` drift apart.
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
  const times = mergeTimes(runs.flatMap(timesOfRun));
  writeFileSync(TIMINGS, `${JSON.stringify(times, null, 2)}\n`);
  console.log(`${Object.keys(times).length} files from ${runs.length} runs: ${TIMINGS}`);
}

/** The seconds of each test file that the log of one shard names. */
export function parseTimes(log) {
  const lines = log.matchAll(/\[test-shards\] time (?:unit|isolated) ([\d.]+) (\S+)$/gm);
  return Object.fromEntries([...lines].map(([, seconds, file]) => [file, Number(seconds)]));
}

/**
 * The time of each file, from the times of each shard of each run, in the order of the file names.
 *
 * A time is the cost of the file multiplied by the slowness of the runner of its shard. Each is the
 * mean of what the other one leaves, so find them in turns. Then the time of a file is the median of
 * its times at normal speed. This needs runs with different plans: with one plan, a shard with slow
 * runners looks the same as a shard with slow files.
 */
export function mergeTimes(shards) {
  const samples = new Map();
  for (const [shard, times] of shards.entries()) {
    for (const [file, time] of Object.entries(times)) {
      if (!samples.has(file)) samples.set(file, []);
      samples.get(file).push({ shard, time });
    }
  }
  // The time of a short file is mostly chance, so it does not tell the speed of a runner.
  const long = [...samples].filter(([, times]) => median(times.map(({ time }) => time)) >= 1);
  let slowness = shards.map(() => 1);
  for (let round = 0; round < 200; round += 1) {
    const left = shards.map(() => []);
    for (const [, times] of long) {
      const cost = geometricMean(times.map(({ shard, time }) => time / slowness[shard]));
      for (const { shard, time } of times) left[shard].push(time / cost);
    }
    const next = left.map((ratios) => (ratios.length > 0 ? geometricMean(ratios) : 1));
    const normal = geometricMean(next);
    slowness = next.map((value) => value / normal);
  }
  return Object.fromEntries(
    [...samples.keys()].sort().map((file) => {
      const times = samples.get(file).map(({ shard, time }) => time / slowness[shard]);
      return [file, Number(median(times).toFixed(2))];
    }),
  );
}

function geometricMean(values) {
  return Math.exp(values.reduce((sum, value) => sum + Math.log(value), 0) / values.length);
}

/** The times of each shard of a run. */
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
  return times;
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
