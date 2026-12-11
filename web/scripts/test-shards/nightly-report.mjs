/**
 * The end of the nightly run (`.github/workflows/nightly.yml`): report the failures and store the
 * coverage.
 *
 *   node nightly-report.mjs <results folder> <shards> <output folder> [--issue]
 *
 * The results folder has the files that `run.mjs` writes for each shard. `TEST_RESULT` is the result
 * of the test jobs and `RUN_URL` is the address of the run. With `--issue`, a failure opens one
 * GitHub issue. The next failures are comments on that issue, until a person closes it.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { areaTable, mergeCoverage } from "./coverage.mjs";

const ISSUE_TITLE = "Nightly tests fail";

function main([folder, total, output, issue]) {
  const shards = Array.from({ length: Number(total) }, (_, at) => at + 1);
  const read = (name) =>
    shards.map((shard) => {
      const path = join(folder, `${name}-${shard}.json`);
      return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
    });

  const results = read("result");
  const failures = describeFailures(results, process.env.TEST_RESULT);
  const coverage = mergeCoverage(read("coverage").filter(Boolean));
  const table = [
    "## Coverage of `web/src/lib`",
    ...(results.includes(undefined) ? ["The coverage is not complete: a shard is missing."] : []),
    areaTable(coverage),
  ].join("\n\n");
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "coverage.json"), JSON.stringify(coverage));
  writeFileSync(join(output, "coverage.md"), `${table}\n`);

  const files = results.reduce((sum, result) => sum + (result?.files ?? 0), 0);
  const report =
    failures.length === 0
      ? `${files} test files passed.`
      : [
          `The nightly run failed: ${process.env.RUN_URL}`,
          failures.join("\n"),
          "A failure in the nightly lane is one that the main suite missed. " +
            "Do not remove that test (AGENTS.md › Tests).",
        ].join("\n\n");
  console.log(`${report}\n\n${table}`);
  if (failures.length > 0 && issue === "--issue") reportIssue(report);
}

/** One Markdown line for each thing that went wrong. */
function describeFailures(results, jobResult) {
  const lines = results.flatMap((result, at) => {
    if (!result) {
      return [
        `- Shard ${at + 1} of ${results.length} did not finish: an error, a cancel or the time limit of the job.`,
      ];
    }
    return result.failed.flatMap(({ file, lane, cases }) => [
      `- \`${file}\` (${lane ? "nightly lane" : "main suite"})`,
      ...cases.map((name) => `  - \`${name}\``),
    ]);
  });
  if (lines.length === 0 && jobResult !== "success") {
    lines.push(`- No test failed, but the test jobs ended as \`${jobResult}\`. Read the log.`);
  }
  return lines;
}

function reportIssue(body) {
  const query = ["--state", "open", "--app", "github-actions", "--json", "number,title"];
  const open = JSON.parse(gh(["issue", "list", ...query])).find(
    ({ title }) => title === ISSUE_TITLE,
  );
  const command = open ? ["comment", String(open.number)] : ["create", "--title", ISSUE_TITLE];
  console.log(gh(["issue", ...command, "--body-file", "-"], body));
}

function gh(args, input) {
  return execFileSync("gh", args, { input, encoding: "utf8" });
}

main(process.argv.slice(2));
