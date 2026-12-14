/**
 * Preload for the test runs of CI: `NODE_OPTIONS=--import=<this file>`.
 *
 * Each test file runs in a process that sends its report to the runner on stdout. With
 * `--test-force-exit`, Node calls `process.exit` after the last test, and that drops the part of the
 * report that the runner did not read yet. The runner does not see the loss: those tests are in no
 * count, and the run is green. So the exit waits until stdout has the full report. A test file that
 * ends before that, for any reason, fails.
 */
import { writeSync } from "node:fs";
import { isMainThread } from "node:worker_threads";

// The runner gives the flag to its test processes. A process or a thread that a test starts inherits
// the environment, but it has no report.
const isTestProcess =
  isMainThread &&
  process.env.NODE_TEST_CONTEXT === "child-v8" &&
  process.execArgv.includes("--test-force-exit");

if (isTestProcess) await reportBeforeExit();

async function reportBeforeExit() {
  const { after } = await import("node:test");
  const { exit, stdout } = process;
  let reported = false;

  after(() => {
    // The arguments as they are: `exit(undefined)` sets the exit code to 0, and `exit()` keeps it. Node
    // calls `exit()` with the exit code 1 already set for an error that came after the end of a test.
    process.exit = (...code) =>
      stdout.write("", (error) => {
        reported = !error;
        exit.apply(process, code);
      });
  });

  process.on("exit", (code) => {
    if (reported || code !== 0) return;
    writeSync(2, `${process.argv[1]} ended before all its tests reported\n`);
    process.exitCode = 1;
  });
}
