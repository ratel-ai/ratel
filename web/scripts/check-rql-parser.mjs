// The RQL parser in a build output: from FOLDER (the server's folder of `.next/standalone`), it
// resolves `pgsql-ast-parser` as the server does from its working folder
// (`synthesis/rql/adapters/parse-worker.ts`), starts one worker thread that loads it, and parses
// one RQL query there. Exit 0 and one "rql parser ok" line, or exit 1 with the reason.
//
//   node web/scripts/check-rql-parser.mjs web/.next/standalone/web
//
// The Dockerfile runs it after `next build`, so an image with no parser package fails its build.
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { Worker } from "node:worker_threads";

const PACKAGE = "pgsql-ast-parser";
const QUERY =
  "select service_name, count(*) as runs from traces where has_error group by 1 order by 2 desc";
/** Far over the start of a production worker: the check finds a missing or broken package. */
const GIVE_UP_MS = 60_000;

const folder = resolve(process.argv[2] ?? ".");

let modulePath;
try {
  modulePath = createRequire(join(folder, "package.json")).resolve(PACKAGE);
} catch {
  fail(`${PACKAGE} is not installed under ${folder}`);
}

const started = performance.now();
const worker = new Worker(
  `
  const { parentPort, workerData } = require("node:worker_threads");
  const statements = require(workerData.modulePath).parse(workerData.query, { locationTracking: true });
  parentPort.postMessage(statements.length);
  `,
  { eval: true, workerData: { modulePath, query: QUERY } },
);
const giveUp = setTimeout(() => {
  void worker.terminate();
  fail(`the parser worker did not answer in ${GIVE_UP_MS} ms`);
}, GIVE_UP_MS);
worker.on("message", (count) => {
  clearTimeout(giveUp);
  const ms = Math.round(performance.now() - started);
  process.stdout.write(
    `rql parser ok: started in ${ms} ms, parsed ${count} statement${count === 1 ? "" : "s"}\n`,
  );
  void worker.terminate();
});
worker.on("error", (error) => {
  clearTimeout(giveUp);
  fail(`the parser worker failed: ${error instanceof Error ? error.message : String(error)}`);
});

function fail(reason) {
  process.stderr.write(`rql parser check failed: ${reason}\n`);
  process.exit(1);
}
