// Parses one text with the test parser and ends: the process must exit by itself.
import { fileURLToPath } from "node:url";
import { ParseWorker } from "../../adapters/parse-worker";

/** The exit code of a process that something holds open after its work. */
const HELD_OPEN = 9;

let ready = 0;
let allReady: () => void = () => {};
const started = new Promise<void>((resolve) => {
  allReady = resolve;
});
const worker = new ParseWorker<number>({
  module: fileURLToPath(new URL("./slow-parser.cjs", import.meta.url)),
  entry: "parse",
  onEvent: (event) => {
    if (event.kind === "ready") ready += 1;
    if (ready === 2) allReady();
  },
});
const parsed = await worker.parse("abc", 2 ** 31 - 1);
// The spare is ready too: from here, nothing of the worker may hold the process.
await started;
process.stdout.write(`${JSON.stringify(parsed.ok ? parsed.value : parsed)}\n`);

// This timer does not hold the process: it runs only while something else does. A process that
// ends by itself is gone before the second turn, however slow the machine is.
let turns = 0;
setInterval(() => {
  turns += 1;
  if (turns === 2) process.exit(HELD_OPEN);
}, 500).unref();
