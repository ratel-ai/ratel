import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import {
  CLOUD_REMOTE_ENDPOINTS,
  CLOUD_REMOTE_ERROR_CODES,
  CLOUD_REMOTE_ERROR_STATUS,
  CLOUD_REMOTE_LIMITS,
  type CloudRemoteEndpointName,
  cloudRemoteErrorSchema,
  cloudRemotePath,
  consoleUserAgentSchema,
} from "./index";

// The vectors of the remote contract: `<endpoint>.<body|query|response>.<case>.json`,
// `error.<case>.json` and `user-agent.<case>.json`. The Cloud routes and the open-source client
// run the same files against what they send and answer.
const VECTORS = join(import.meta.dirname, "vectors");
const PARTS = ["body", "query", "response"] as const;
type Part = (typeof PARTS)[number];

const ENDPOINT_NAMES = Object.keys(CLOUD_REMOTE_ENDPOINTS) as CloudRemoteEndpointName[];
/** Words that would name the service that runs the VMs, or its ids. */
const PROVIDER_WORDS = /boat|e2b|daytona|modal|firecracker|provider|sandboxid/i;

for (const kind of ["valid", "invalid"] as const) {
  test(`each ${kind} vector is ${kind} for its schema`, () => {
    const files = readdirSync(join(VECTORS, kind));
    assert.ok(files.length > 0);
    for (const file of files) {
      const body = JSON.parse(readFileSync(join(VECTORS, kind, file), "utf8"));
      assert.equal(schemaOfVector(file).safeParse(body).success, kind === "valid", file);
    }
  });
}

test("each endpoint has a valid vector for each part and at least one invalid vector", () => {
  const valid = readdirSync(join(VECTORS, "valid"));
  const invalid = readdirSync(join(VECTORS, "invalid"));
  for (const name of ENDPOINT_NAMES) {
    for (const part of PARTS) {
      if (part === "response" || part in CLOUD_REMOTE_ENDPOINTS[name])
        assert.ok(
          valid.some((file) => file.startsWith(`${name}.${part}.`)),
          `${name}.${part} has a valid vector`,
        );
    }
    assert.ok(
      invalid.some((file) => file.startsWith(`${name}.`)),
      `${name} has an invalid vector`,
    );
  }
});

test("the error codes are a closed list, each with an HTTP status", () => {
  assert.deepEqual([...CLOUD_REMOTE_ERROR_CODES].sort(), [
    "budget_exceeded",
    "forbidden_scope",
    "invalid",
    "not_found",
    "quota_exceeded",
    "service_off",
    "too_large",
    "unauthorized",
  ]);
  for (const code of CLOUD_REMOTE_ERROR_CODES)
    assert.ok(CLOUD_REMOTE_ERROR_STATUS[code] >= 400, code);
  assert.equal(
    cloudRemoteErrorSchema.safeParse({ error: { code: "rate_limited", message: "x" } }).success,
    false,
  );
});

test("each endpoint names its size limits, and each one exists", () => {
  for (const name of ENDPOINT_NAMES)
    for (const limit of CLOUD_REMOTE_ENDPOINTS[name].limits)
      assert.ok(limit in CLOUD_REMOTE_LIMITS, `${name}: ${limit}`);
  const withBody = ENDPOINT_NAMES.filter((name) => "body" in CLOUD_REMOTE_ENDPOINTS[name]);
  for (const name of withBody)
    assert.ok(CLOUD_REMOTE_ENDPOINTS[name].limits.length > 0, `${name} names a limit`);
});

test("a POST that creates something or spends needs an idempotency key", () => {
  for (const name of ENDPOINT_NAMES) {
    const endpoint = CLOUD_REMOTE_ENDPOINTS[name];
    assert.equal(endpoint.idempotent, endpoint.method === "POST", name);
  }
});

test("no field of a schema names the service that runs the VMs", () => {
  for (const name of ENDPOINT_NAMES) {
    for (const part of PARTS) {
      const schema = (CLOUD_REMOTE_ENDPOINTS[name] as Record<string, unknown>)[part];
      if (!(schema instanceof z.ZodType)) continue;
      for (const key of propertyNames(z.toJSONSchema(schema, { unrepresentable: "any" })))
        assert.doesNotMatch(key, PROVIDER_WORDS, `${name}.${part}: ${key}`);
    }
  }
  for (const file of readdirSync(join(VECTORS, "valid")))
    assert.doesNotMatch(readFileSync(join(VECTORS, "valid", file), "utf8"), PROVIDER_WORDS, file);
});

test("a path fills each id, URL-encoded, under the v1 prefix", () => {
  assert.equal(
    cloudRemotePath("getJob", { vmId: "vm_1", jobId: "a/b" }),
    "/api/cloud/v1/vms/vm_1/jobs/a%2Fb",
  );
  assert.throws(() => cloudRemotePath("getVm"), /needs vmId/);
});

/** The schema that a vector file checks, from its name. */
function schemaOfVector(file: string): z.ZodType {
  const [head, part] = file.split(".");
  if (head === "error") return cloudRemoteErrorSchema;
  if (head === "user-agent") return consoleUserAgentSchema;
  assert.ok(head && head in CLOUD_REMOTE_ENDPOINTS, `${file}: no endpoint ${head}`);
  assert.ok(PARTS.includes(part as Part), `${file}: no part ${part}`);
  const endpoint = CLOUD_REMOTE_ENDPOINTS[head as CloudRemoteEndpointName] as Record<
    string,
    unknown
  >;
  const schema = endpoint[part as Part];
  if (part === "response" && schema === null) return z.null();
  assert.ok(schema instanceof z.ZodType, `${file}: ${head} has no ${part}`);
  return schema;
}

/** Each property name of a JSON Schema, at any depth. */
function propertyNames(schema: unknown): string[] {
  if (Array.isArray(schema)) return schema.flatMap(propertyNames);
  if (typeof schema !== "object" || schema === null) return [];
  const own = Object.entries(schema as Record<string, unknown>);
  const properties = (schema as { properties?: Record<string, unknown> }).properties;
  return [...Object.keys(properties ?? {}), ...own.flatMap(([, value]) => propertyNames(value))];
}
