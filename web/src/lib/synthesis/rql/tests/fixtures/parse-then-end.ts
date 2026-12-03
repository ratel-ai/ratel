// Parses one text with the test parser and ends: the process must exit by itself.
import { fileURLToPath } from "node:url";
import { ParseWorker } from "../../adapters/parse-worker";

const worker = new ParseWorker<number>({
  module: fileURLToPath(new URL("./slow-parser.cjs", import.meta.url)),
  entry: "parse",
});
const parsed = await worker.parse("abc", 1_000);
process.stdout.write(`${JSON.stringify(parsed.ok ? parsed.value : parsed)}\n`);
