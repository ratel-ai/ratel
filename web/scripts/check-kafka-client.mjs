// The Kafka client of INGEST_KAFKA_CLIENT=confluent in a build output (ADR-0031): from FOLDER (the
// server's folder of `.next/standalone`), it loads `@confluentinc/kafka-javascript` as the server
// does: through the hashed copy that Turbopack puts in `.next/node_modules` for an external
// package, else from FOLDER's own node_modules. The package finds its librdkafka addon through
// `bindings`, which Next's file trace does not follow, so a missing binary shows only here.
// Exit 0 and one "kafka client ok" line, or exit 1 with the reason.
//
//   node web/scripts/check-kafka-client.mjs web/.next/standalone/web
//
// The Dockerfile runs it in the runtime image, so an image without the binary fails its build.
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const SCOPE = "@confluentinc";
const NAME = "kafka-javascript";

const folder = resolve(process.argv[2] ?? ".");
const require = createRequire(join(folder, "package.json"));

let path;
try {
  path = serverCopy() ?? require.resolve(`${SCOPE}/${NAME}`);
} catch {
  fail(`${SCOPE}/${NAME} is not installed under ${folder}`);
}

try {
  const { librdkafkaVersion } = require(path);
  process.stdout.write(`kafka client ok: librdkafka ${librdkafkaVersion}\n`);
} catch (error) {
  fail(`${SCOPE}/${NAME} does not load: ${error instanceof Error ? error.message : String(error)}`);
}

/** Turbopack's copy for the server chunks: `.next/node_modules/@confluentinc/kafka-javascript-<hash>`. */
function serverCopy() {
  const scope = join(folder, ".next", "node_modules", SCOPE);
  let names;
  try {
    names = readdirSync(scope);
  } catch {
    return undefined;
  }
  const name = names.find((entry) => entry === NAME || entry.startsWith(`${NAME}-`));
  return name ? join(scope, name) : undefined;
}

function fail(reason) {
  process.stderr.write(`kafka client check failed: ${reason}\n`);
  process.exit(1);
}
