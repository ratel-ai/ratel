import assert from "node:assert/strict";
import { test } from "node:test";
import type { SpanEnrichmentContext } from "@/lib/platform/otel/enrich";
import { parseClient, recordClient } from "./client-version";

test("parses each Ratel client with its version, and ignores the runtime after it", () => {
  assert.deepEqual(parseClient("ratel-cli/0.9.0"), { name: "cli", version: "0.9.0" });
  assert.deepEqual(parseClient("ratel-sdk-ts/1.2.3 node/24.1.0"), {
    name: "sdk-ts",
    version: "1.2.3",
  });
  // A Python package version follows PEP 440, not semver.
  assert.deepEqual(parseClient("ratel-sdk-python/0.4.0rc1 python/3.12"), {
    name: "sdk-python",
    version: "0.4.0rc1",
  });
  assert.deepEqual(parseClient("ratel-sdk-python/0.4.0-rc.1 python/3.12"), {
    name: "sdk-python",
    version: "0.4.0-rc.1",
  });
  assert.deepEqual(parseClient("ratel-console/2.0.0+build.7 (oss)"), {
    name: "console",
    version: "2.0.0+build.7",
  });
});

test("an absent or empty header names no client", () => {
  assert.equal(parseClient(null), null);
  assert.equal(parseClient(undefined), null);
  assert.equal(parseClient(""), null);
});

test("a header of another tool, or an unknown Ratel client, names no client", () => {
  assert.equal(parseClient("curl/8.7.1"), null);
  assert.equal(parseClient("python-requests/2.32.3"), null);
  assert.equal(parseClient("Mozilla/5.0 ratel-cli/1.0.0"), null);
  assert.equal(parseClient("ratel-browser/1.0.0"), null);
  assert.equal(parseClient("ratel-cli/latest"), null);
  assert.equal(parseClient("ratel-cli/1.0"), null);
  assert.equal(parseClient("ratel-cli/1.0.0;rm"), null);
});

test("a version longer than 32 characters names no client", () => {
  const long = `1.0.0-${"a".repeat(27)}`;
  assert.equal(long.length, 33);
  assert.equal(parseClient(`ratel-cli/${long}`), null);
  assert.deepEqual(parseClient(`ratel-cli/${long.slice(0, 32)}`), {
    name: "cli",
    version: long.slice(0, 32),
  });
});

test("a long hostile header is rejected fast, without regex backtracking", () => {
  const hostile = `ratel-cli/1.1.1${"1".repeat(15_000)}!`;
  const startedAt = performance.now();
  assert.equal(parseClient(hostile), null);
  assert.ok(performance.now() - startedAt < 20, "parseClient took too long");
});

test("a header with a line break names no client", () => {
  assert.equal(parseClient("ratel-cli/1.0.0\nlevel=error msg=forged"), null);
  assert.equal(parseClient("ratel-cli/1.0.0\r\n"), null);
});

test("recordClient tags the request span and returns the log fields", () => {
  const annotations: SpanEnrichmentContext[] = [];
  const request = new Request("https://app.ratel.sh/api/v1/traces", {
    headers: { "user-agent": "ratel-cli/0.9.0 node/24.1.0" },
  });

  const fields = recordClient(request, (context) => annotations.push(context));

  assert.deepEqual(fields, { client_name: "cli", client_version: "0.9.0" });
  assert.deepEqual(annotations, [{ client_name: "cli", client_version: "0.9.0" }]);
});

test("recordClient records nothing without a Ratel client", () => {
  const annotations: SpanEnrichmentContext[] = [];
  const request = new Request("https://app.ratel.sh/api/v1/traces", {
    headers: { "user-agent": "curl/8.7.1" },
  });

  assert.deepEqual(
    recordClient(request, (context) => annotations.push(context)),
    {},
  );
  assert.deepEqual(annotations, []);
});
