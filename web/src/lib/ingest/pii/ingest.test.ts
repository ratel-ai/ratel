import assert from "node:assert/strict";
import { test } from "node:test";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import {
  createPiiIngest,
  DEV_PII_HASH_SECRET,
  type PiiBatchReport,
  type PiiIngestDeps,
  piiHashSecret,
} from "@/lib/ingest/pii/ingest";
import type { StoredPiiSettings } from "@/lib/ingest/pii/store";
import { PII_REDACTED_KEY } from "@/lib/ingest/pii/telemetry";
import { type PiiDetector, PiiDetectorUnavailableError } from "@/lib/ingest/pii/types";

const ON: StoredPiiSettings = {
  enabled: true,
  preset: "standard",
  overrides: {},
  maskStyle: "label",
  rules: [],
  salt: "salt-of-project",
};

function span(over: Partial<DecodedSpan> = {}): DecodedSpan {
  return {
    traceId: "t".repeat(32),
    spanId: "s".repeat(16),
    parentSpanId: null,
    name: "chat gpt-4o",
    kind: 3,
    startUnixMs: 1,
    endUnixMs: 2,
    attributes: {},
    events: [],
    statusCode: 0,
    resourceAttributes: {},
    scopeName: null,
    ...over,
  };
}

function setup(over: Partial<PiiIngestDeps> = {}, settings: StoredPiiSettings | null = ON) {
  const reports: PiiBatchReport[] = [];
  const failures: unknown[] = [];
  const reads: string[] = [];
  let now = 0;
  const ingest = createPiiIngest({
    secret: () => "test-secret",
    settings: async (projectId) => {
      reads.push(projectId);
      return settings;
    },
    available: async () => true,
    now: () => now,
    report: (batch) => reports.push(batch),
    captureFailure: (error) => failures.push(error),
    ...over,
  });
  return {
    ingest,
    reports,
    failures,
    reads,
    advance(ms: number) {
      now += ms;
    },
  };
}

test("spans: content under every key, span events, the name and the ids are masked in place", async () => {
  const resource = { "service.name": "shop", "user.id": "ana@example.com" };
  const first = span({
    name: "POST /users/ana@example.com",
    attributes: {
      "gen_ai.input.messages": JSON.stringify([
        { role: "user", parts: [{ type: "text", content: "Card 4111 1111 1111 1111" }] },
      ]),
      "ai.prompt.messages": '[{"role":"user","content":"mail ana@example.com"}]',
      "gen_ai.tool.call.result": '{"first_name":"Ana","orderId":1751800000123}',
      "gen_ai.usage.input_tokens": 1200,
      "gen_ai.request.model": "gpt-4o",
      "session.id": "ana@example.com",
      "enduser.id": "u_12345",
    },
    events: [
      { name: "gen_ai.user.message", timeUnixMs: 1, attributes: { content: "+34 612 345 678" } },
    ],
    resourceAttributes: resource,
  });
  const second = span({ spanId: "2".repeat(16), resourceAttributes: resource });
  const { ingest, reports } = setup();

  assert.equal(await ingest.enabled("p"), true);
  await ingest.spans("p", [first, second]);

  assert.equal(first.name, "POST /users/[EMAIL]");
  assert.deepEqual(JSON.parse(String(first.attributes["gen_ai.input.messages"])), [
    { role: "user", parts: [{ type: "text", content: "Card [CARD]" }] },
  ]);
  assert.equal(
    first.attributes["ai.prompt.messages"],
    '[{"role":"user","content":"mail [EMAIL]"}]',
  );
  assert.equal(
    first.attributes["gen_ai.tool.call.result"],
    '{"first_name":"[NAME]","orderId":1751800000123}',
  );
  assert.equal(first.attributes["gen_ai.usage.input_tokens"], 1200);
  assert.equal(first.attributes["gen_ai.request.model"], "gpt-4o");
  assert.equal(first.attributes["enduser.id"], "u_12345");
  assert.deepEqual(first.events[0].attributes, { content: "[PHONE]" });
  // A session or a user that is an email: one long token, the same everywhere it stands.
  const token = String(first.attributes["session.id"]);
  assert.match(token, /^\[EMAIL_[0-9a-f]{16}\]$/);
  assert.equal(resource["user.id"], token);
  assert.equal(resource["service.name"], "shop");
  // A count on the span that changed; the resource is shared and is read once.
  assert.equal(first.attributes[PII_REDACTED_KEY], 7);
  assert.equal(second.attributes[PII_REDACTED_KEY], undefined);
  assert.deepEqual(
    reports.map(({ projectId, signal, found, failed, types }) => ({
      projectId,
      signal,
      found,
      failed,
      types,
    })),
    [
      {
        projectId: "p",
        signal: "traces",
        found: 7,
        failed: 0,
        types: { EMAIL: 4, CREDIT_CARD: 1, PERSON_NAME: 1, PHONE: 1 },
      },
    ],
  );
});

test("spans: the status message is masked with the span's other text", async () => {
  const failed = span({
    statusCode: 2,
    statusMessage: "upstream refused the call for ana@example.com",
  });
  const { ingest, reports } = setup();

  await ingest.enabled("p");
  await ingest.spans("p", [failed]);

  assert.equal(failed.statusMessage, "upstream refused the call for [EMAIL]");
  assert.equal(failed.attributes[PII_REDACTED_KEY], 1);
  assert.equal(reports[0]?.found, 1);
});

test("off: no row, a row that is off, or the switch off leave a batch as it was", async () => {
  const cases: [Partial<PiiIngestDeps>, StoredPiiSettings | null][] = [
    [{}, null],
    [{}, { ...ON, enabled: false }],
    [{ available: async () => false }, ON],
  ];
  for (const [over, settings] of cases) {
    const { ingest, reports } = setup(over, settings);
    const one = span({ attributes: { "gen_ai.input.messages": "mail ana@example.com" } });
    const row = { body: "mail ana@example.com", attributes: {} };
    assert.equal(await ingest.enabled("p"), false);
    await ingest.spans("p", [one]);
    assert.equal(await ingest.logs("p", [row]), false);
    assert.deepEqual(one.attributes, { "gen_ai.input.messages": "mail ana@example.com" });
    assert.equal(row.body, "mail ana@example.com");
    assert.deepEqual(reports, []);
  }
});

test("a project's choice is read once a minute; its types and its mask style are used", async () => {
  const choice: StoredPiiSettings = {
    ...ON,
    overrides: { PHONE: false },
    maskStyle: "hashed",
  };
  const { ingest, reads, advance } = setup({}, choice);
  const one = span({ attributes: { text: "ana@example.com or +34 612 345 678" } });
  await ingest.spans("p", [one]);
  assert.match(String(one.attributes.text), /^\[EMAIL_[0-9a-f]{6}\] or \+34 612 345 678$/);
  await ingest.enabled("p");
  advance(59_000);
  await ingest.enabled("p");
  assert.deepEqual(reads, ["p"]);
  advance(2_000);
  await ingest.enabled("p");
  await ingest.enabled("other");
  assert.deepEqual(reads, ["p", "p", "other"]);
});

test("log rows and runtime events: the content is masked, the ids of a row stay", async () => {
  const { ingest, reports } = setup();
  const row = {
    id: "log-1",
    eventName: "gen_ai.user.message",
    body: { content: "I am ana@example.com", role: "user" },
    attributes: { "gen_ai.system": "openai", "user.id": "ana@example.com" } as Record<
      string,
      unknown
    >,
  };
  assert.equal(await ingest.logs("p", [row]), true);
  assert.deepEqual(row.body, { content: "I am [EMAIL]", role: "user" });
  assert.equal(row.attributes["gen_ai.system"], "openai");
  assert.match(String(row.attributes["user.id"]), /^\[EMAIL_[0-9a-f]{16}\]$/);
  assert.equal(row.id, "log-1");

  const event = {
    type: "tool_search",
    toolId: "send_email",
    query: "refund for ana@example.com",
    errorMessage: "No such user +34 612 345 678",
    payload: { args: { card_number: "4111111111111111" }, code: "NO_SUCH_TOOL" },
    sessionId: "sess_42",
    endUserId: "ana@example.com",
  };
  assert.equal(await ingest.events("p", [event]), true);
  assert.equal(event.query, "refund for [EMAIL]");
  assert.equal(event.errorMessage, "No such user [PHONE]");
  assert.deepEqual(event.payload, { args: { card_number: "[CARD]" }, code: "NO_SUCH_TOOL" });
  assert.equal(event.sessionId, "sess_42");
  assert.equal(event.toolId, "send_email");
  assert.match(String(event.endUserId), /^\[EMAIL_[0-9a-f]{16}\]$/);
  assert.deepEqual(
    reports.map((batch) => batch.signal),
    ["logs", "events"],
  );
});

test("a detector that fails on a value: the value is not stored, the batch is, and it is reported", async () => {
  const broken: PiiDetector = {
    id: "broken",
    detect: () => {
      throw new Error("a rule broke");
    },
  };
  const { ingest, reports, failures } = setup({ detectors: [broken] });
  const one = span({
    attributes: {
      text: "mail ana@example.com",
      "gen_ai.usage.input_tokens": 3,
      card_number: 4111111111111111,
      "user.phone": 14155552671,
    },
  });
  await ingest.spans("p", [one]);
  assert.equal(one.attributes.text, "[REDACTION_FAILED]");
  // The trace keeps its tokens; a number under a name that says what it is goes as text does.
  assert.equal(one.attributes["gen_ai.usage.input_tokens"], 3);
  assert.equal(one.attributes.card_number, "[REDACTION_FAILED]");
  assert.equal(one.attributes["user.phone"], "[REDACTION_FAILED]");
  assert.equal(reports[0].failed > 0, true);
  assert.equal(failures.length, 1);
  assert.match(String((failures[0] as Error).message), /could not check a value/);
});

test("a detector that cannot be reached, or a choice that cannot be read, stops the batch", async () => {
  const down: PiiDetector = {
    id: "model",
    detect: () => {
      throw new PiiDetectorUnavailableError("the model does not answer");
    },
  };
  const unreachable = setup({ detectors: [down] });
  const one = span({ attributes: { text: "mail ana@example.com" } });
  await assert.rejects(unreachable.ingest.spans("p", [one]), PiiDetectorUnavailableError);

  const unread = setup({
    settings: async () => {
      throw new Error("the database does not answer");
    },
  });
  await assert.rejects(unread.ingest.enabled("p"), /database does not answer/);
  await assert.rejects(unread.ingest.spans("p", [one]), /database does not answer/);
});

test("a switch that cannot be read stops the batch, and is asked again on the next one", async () => {
  let down = true;
  const { ingest, reads } = setup({
    available: async () => {
      if (down) throw new Error("the flags do not answer");
      return true;
    },
  });
  const one = span({ attributes: { text: "mail ana@example.com" } });
  await assert.rejects(ingest.enabled("p"), /flags do not answer/);
  await assert.rejects(ingest.spans("p", [one]), /flags do not answer/);
  await assert.rejects(ingest.logs("p", [{ body: "ana@example.com", attributes: {} }]), /flags/);
  // Nothing was masked and nothing was decided: the batch is not stored as it is.
  assert.equal(one.attributes.text, "mail ana@example.com");
  assert.deepEqual(reads, []);
  // The failed read is not kept for a minute as "off".
  down = false;
  assert.equal(await ingest.enabled("p"), true);
  await ingest.spans("p", [one]);
  assert.equal(one.attributes.text, "mail [EMAIL]");
});

test("the secret of tokens: the configured one, a public one only locally, none when deployed", () => {
  const config = (environment: string, hashSalt?: string) =>
    ({ app: { environment }, traceSignals: { hashSalt } }) as Parameters<typeof piiHashSecret>[0];
  assert.equal(piiHashSecret(config("production", "set-secret")), "set-secret");
  assert.equal(piiHashSecret(config("development")), DEV_PII_HASH_SECRET);
  assert.equal(piiHashSecret(config("production")), null);
  assert.equal(piiHashSecret(config("staging")), null);
});

test("a deployment without the secret masks an id as its label, with no token", async () => {
  const keyed = setup();
  const bare = setup({ secret: () => null });
  const ids = () => span({ attributes: { "session.id": "ana@example.com" } });
  const withKey = ids();
  const without = ids();
  await keyed.ingest.spans("p", [withKey]);
  await bare.ingest.spans("p", [without]);
  assert.match(String(withKey.attributes["session.id"]), /^\[EMAIL_[0-9a-f]{16}\]$/);
  assert.equal(without.attributes["session.id"], "[EMAIL]");
  // The token depends on the secret, not only on the project's salt.
  const other = setup({ secret: () => "another-secret" });
  const third = ids();
  await other.ingest.spans("p", [third]);
  assert.notEqual(third.attributes["session.id"], withKey.attributes["session.id"]);
});
