import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildTestTraceBody,
  describeTestTraceAnswer,
  describeTestTraceNetworkError,
  type SendTestTraceDeps,
  sendTestTrace,
  TEST_TRACE_ATTRIBUTE,
  TEST_TRACE_KEY_TTL_MS,
} from "./test-trace";

const ENDPOINT = "https://ratel.example.com/v1/traces";
const NOW = new Date("2026-12-07T12:00:00.000Z");
const IDS = { traceId: "a".repeat(32), spanId: "b".repeat(16) };

type Span = { attributes: { key: string; value: Record<string, unknown> }[] } & Record<
  string,
  unknown
>;

function firstSpan(body: Record<string, unknown>): Span {
  const rs = (body.resourceSpans as { scopeSpans: { spans: Span[] }[] }[])[0];
  const span = rs?.scopeSpans[0]?.spans[0];
  assert.ok(span);
  return span;
}

test("the test span is a model call at the time it is sent, under the project's service name", () => {
  const body = buildTestTraceBody({ serviceName: "support-bot", now: NOW, ids: IDS });
  const resource = (body.resourceSpans as { resource: Span }[])[0]?.resource;
  assert.deepEqual(resource?.attributes[0], {
    key: "service.name",
    value: { stringValue: "support-bot" },
  });
  const span = firstSpan(body);
  assert.equal(span.traceId, IDS.traceId);
  assert.equal(span.spanId, IDS.spanId);
  assert.equal(span.endTimeUnixNano, "1796644800000000000");
  assert.equal(span.startTimeUnixNano, "1796644798800000000");
  const keys = span.attributes.map((a) => a.key);
  for (const key of [
    "gen_ai.operation.name",
    "gen_ai.request.model",
    "gen_ai.usage.input_tokens",
    "gen_ai.usage.output_tokens",
    TEST_TRACE_ATTRIBUTE,
  ]) {
    assert.ok(keys.includes(key), `carries ${key}`);
  }
});

test("each answer says what to check", () => {
  assert.equal(describeTestTraceAnswer(ENDPOINT, 202, "{}").ok, true);
  const refused = describeTestTraceAnswer(ENDPOINT, 401, '{"error":"Invalid or revoked API key."}');
  assert.equal(refused.ok, false);
  assert.match(
    refused.message,
    /refused the key \(401\): Invalid or revoked API key\..*Authorization/,
  );
  assert.match(describeTestTraceAnswer(ENDPOINT, 404, "<html>").message, /BASE_URL/);
  assert.match(describeTestTraceAnswer(ENDPOINT, 413, "").message, /proxy.*body size/);
  assert.equal(
    describeTestTraceAnswer(ENDPOINT, 503, "busy").message,
    `${ENDPOINT} answered 503: busy.`,
  );
});

test("a request with no answer names the error code and the setting to check", () => {
  const refused = Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
  });
  assert.match(
    describeTestTraceNetworkError(ENDPOINT, refused).message,
    /Could not reach .* \(ECONNREFUSED\)\. .*BASE_URL/,
  );
  const unknownHost = Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("dns"), { code: "ENOTFOUND" }),
  });
  assert.match(describeTestTraceNetworkError(ENDPOINT, unknownHost).message, /does not resolve/);
  const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
  assert.match(describeTestTraceNetworkError(ENDPOINT, timeout).message, /\(TimeoutError\)/);
});

function deps(overrides: Partial<SendTestTraceDeps> = {}) {
  const calls: { issued: Date[]; revoked: string[]; sent: { url: string; init: RequestInit }[] } = {
    issued: [],
    revoked: [],
    sent: [],
  };
  const base: SendTestTraceDeps = {
    endpoint: ENDPOINT,
    serviceName: "support-bot",
    now: () => NOW,
    ids: () => IDS,
    issueKey: async (expiresAt) => {
      calls.issued.push(expiresAt);
      return { id: "key-1", plaintext: "rtl_pub_test" };
    },
    revokeKey: async (id) => {
      calls.revoked.push(id);
    },
    fetch: async (url, init) => {
      calls.sent.push({ url, init });
      return new Response(null, { status: 202 });
    },
  };
  return { deps: { ...base, ...overrides }, calls };
}

test("a send posts the span with the short-lived key, then revokes it", async () => {
  const { deps: d, calls } = deps();
  const result = await sendTestTrace(d);
  assert.equal(result.ok, true);
  assert.deepEqual(calls.issued, [new Date(NOW.getTime() + TEST_TRACE_KEY_TTL_MS)]);
  assert.equal(calls.sent.length, 1);
  assert.equal(calls.sent[0]?.url, ENDPOINT);
  const headers = calls.sent[0]?.init.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer rtl_pub_test");
  assert.equal(headers["content-type"], "application/json");
  assert.equal(firstSpan(JSON.parse(String(calls.sent[0]?.init.body))).spanId, IDS.spanId);
  assert.deepEqual(calls.revoked, ["key-1"]);
});

test("the key is revoked when the send fails, and the failure is reported", async () => {
  const { deps: d, calls } = deps({
    fetch: async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    },
  });
  const result = await sendTestTrace(d);
  assert.equal(result.ok, false);
  assert.match(result.message, /ECONNREFUSED/);
  assert.deepEqual(calls.revoked, ["key-1"]);
});

test("a redirect is reported, not followed with the key", async () => {
  const { deps: d, calls } = deps({
    fetch: async () =>
      new Response(null, {
        status: 308,
        headers: { location: "https://other.example.com/v1/traces" },
      }),
  });
  const result = await sendTestTrace(d);
  assert.equal(result.ok, false);
  assert.match(result.message, /redirected \(308\) to https:\/\/other\.example\.com/);
  assert.deepEqual(calls.revoked, ["key-1"]);
});
