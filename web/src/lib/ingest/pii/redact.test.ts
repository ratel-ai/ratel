import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "node:test";
import { PII_TYPE_IDS } from "@/lib/ingest/pii/catalogue";
import { createCollector, MAX_NESTING, scanJson } from "@/lib/ingest/pii/collect";
import { hmacSha256Hex, piiHashKey, sha256Hex } from "@/lib/ingest/pii/hash";
import { hashedLabel, maskValue } from "@/lib/ingest/pii/mask";
import { mergeFindings } from "@/lib/ingest/pii/merge";
import { overridesFor, policyOf, selectedTypes } from "@/lib/ingest/pii/presets";
import {
  previewRedaction,
  redactCollected,
  redactCollectedSync,
  redactText,
} from "@/lib/ingest/pii/redact";
import {
  type PiiDetector,
  PiiDetectorUnavailableError,
  type PiiFinding,
  type PiiPolicy,
  REDACTION_FAILED,
} from "@/lib/ingest/pii/types";

const fake = (...parts: string[]) => parts.join("");

const policy = (over: Partial<PiiPolicy> = {}): PiiPolicy => ({
  types: new Set(PII_TYPE_IDS),
  strict: false,
  style: "label",
  salt: "project-salt",
  ...over,
});

test("sha256: the same digest as the platform's", () => {
  for (const text of ["", "abc", "ana.rios@example.com", "é".repeat(200), "x".repeat(1000)]) {
    assert.equal(sha256Hex(text), createHash("sha256").update(text).digest("hex"));
  }
});

test("plain text: each value becomes its label, the rest stays", () => {
  assert.equal(
    redactText("Write to ana.rios@example.com or call +34 612 345 678.", policy()),
    "Write to [EMAIL] or call [PHONE].",
  );
  assert.equal(
    redactText("Nothing personal here, 42 tokens.", policy()),
    "Nothing personal here, 42 tokens.",
  );
});

test("a type that is off is left as it is", () => {
  const only = policy({ types: new Set(["EMAIL"]) });
  assert.equal(redactText("ana@example.com +34 612 345 678", only), "[EMAIL] +34 612 345 678");
});

test("JSON in a string: only the changed values change, every other byte stays", () => {
  const source =
    '{ "user": {"email":"ana@example.com", "first_name": "Ana","orderId": 17518000000000001234},\n  "note":"shipped" }';
  const masked = redactText(source, policy());
  assert.equal(
    masked,
    '{ "user": {"email":"[EMAIL]", "first_name": "[NAME]","orderId": 17518000000000001234},\n  "note":"shipped" }',
  );
  JSON.parse(masked);
});

test("JSON in JSON in a string, and a number under a field name", () => {
  const inner = JSON.stringify({
    phone: 34612345678,
    token: 1200,
    accessToken: fake("abc", "DEF123"),
  });
  const source = JSON.stringify({ result: inner, count: 3 });
  const masked = JSON.parse(redactText(source, policy()));
  assert.deepEqual(JSON.parse(masked.result), {
    phone: "[PHONE]",
    token: 1200,
    accessToken: "[SECRET]",
  });
  assert.equal(masked.count, 3);
});

test("a number that is a card is masked, as an attribute and in JSON; a count stays a number", () => {
  // In JSON in a string: the name says what it is, or the number stays.
  assert.equal(
    redactText('{"pan":4111111111111111,"count":4111111111111111,"ms":1796643310021}', policy()),
    '{"pan":"[CARD]","count":4111111111111111,"ms":1796643310021}',
  );
  // The id of a record is still that id, with a check digit or not.
  assert.equal(
    redactText('{"order_id":4111111111111111}', policy()),
    '{"order_id":4111111111111111}',
  );
  // A span's own numbers: a card under a card's name, a phone under a person's name, nothing else.
  const attributes: Record<string, unknown> = {
    card_number: 4111111111111111,
    "payment.card": 5555555555554444,
    "payment.reference": 5555555555554444,
    "user.phone": 14155552671,
    "gen_ai.usage.input_tokens": 1200,
    "gen_ai.request.max_tokens": 4096,
    "http.response.status_code": 200,
    "server.port": 8443,
    start_ns: 1796643310021000000,
    token: 128000,
  };
  const collector = createCollector();
  collector.map(attributes);
  const outcome = redactCollectedSync(collector, policy());
  collector.finish();
  assert.deepEqual(attributes, {
    card_number: "[CARD]",
    "payment.card": "[CARD]",
    "payment.reference": 5555555555554444,
    "user.phone": "[PHONE]",
    "gen_ai.usage.input_tokens": 1200,
    "gen_ai.request.max_tokens": 4096,
    "http.response.status_code": 200,
    "server.port": 8443,
    start_ns: 1796643310021000000,
    token: 128000,
  });
  assert.deepEqual(
    [...outcome.counts],
    [
      ["CREDIT_CARD", 2],
      ["PHONE", 1],
    ],
  );
});

test("a field's own name that is an email or a phone is masked, and two names stay two", () => {
  const token = (type: string) => new RegExp(`^\\[${type}_[0-9a-f]{16}\\]$`);
  // In JSON in a string: the order and every other byte stay.
  const masked = redactText(
    '{"seen": {"ana@example.com": 1, "bo@example.com": 2, "role": "user"}, "+14155552671": {"ok": true}}',
    policy(),
  );
  const parsed = JSON.parse(masked) as Record<string, Record<string, unknown>>;
  const [ana, bo, role] = Object.keys(parsed.seen);
  assert.match(ana, token("EMAIL"));
  assert.match(bo, token("EMAIL"));
  assert.notEqual(ana, bo);
  assert.equal(role, "role");
  assert.deepEqual(Object.values(parsed.seen), [1, 2, "user"]);
  assert.match(Object.keys(parsed)[1], token("PHONE"));
  assert.equal(masked.includes("example.com"), false);
  assert.equal(masked.includes("4155552671"), false);

  // In a value that is an object: the same names, in the same order, with their values.
  const body: Record<string, unknown> = {
    counts: {
      "ana@example.com": 1,
      plain: 2,
      "Ana@Example.com": 3,
      "bo@example.com": "bo@example.com",
    },
    order_17518000000000001234: "kept",
    "550e8400-e29b-41d4-a716-446655440000": "kept",
  };
  const collector = createCollector();
  collector.value(body, () => {});
  redactCollectedSync(collector, policy({ style: "partial" }));
  collector.finish();
  const counts = body.counts as Record<string, unknown>;
  const names = Object.keys(counts);
  assert.match(names[0], token("EMAIL"));
  assert.equal(names[1], "plain");
  // One person in two spellings is one token: the second name says so, and no value is lost.
  assert.equal(names[2], `${names[0]}#2`);
  assert.match(names[3], token("EMAIL"));
  assert.deepEqual(Object.values(counts), [1, 2, 3, "b***@e***.com"]);
  assert.deepEqual(Object.keys(body), [
    "counts",
    "order_17518000000000001234",
    "550e8400-e29b-41d4-a716-446655440000",
  ]);

  // A span's own attribute names are OpenTelemetry's, not data: they are not read.
  const attributes: Record<string, unknown> = { "ana@example.com": "x", password: "hunter2" };
  const top = createCollector();
  top.map(attributes);
  redactCollectedSync(top, policy());
  top.finish();
  assert.deepEqual(Object.keys(attributes), ["ana@example.com", "password"]);
});

test("what is not personal is left: dates, paging tokens, a `cid`, a `uid`, a number that is no date", () => {
  const cases: [string, string][] = [
    // A date and a time after a word about phones is still a date and a time.
    ["Phone call started 2024-01-15 10:30:00", "Phone call started 2024-01-15 10:30:00"],
    ["Mobile launch date: 2024-01-15", "Mobile launch date: 2024-01-15"],
    ["phone check at 15.01.2024 09:12", "phone check at 15.01.2024 09:12"],
    ["phone 0532 123 45 67", "phone [PHONE]"],
    ["call me 06 12 34 56 78", "call me [PHONE]"],
    // A page of results is not a credential; an access token still is.
    [
      '{"next_page_token":"abc123def456ghi789","nextPageToken":"CgwI2Lu","sync_token":"x1y2z3","continuation_token":"c0ffee42"}',
      '{"next_page_token":"abc123def456ghi789","nextPageToken":"CgwI2Lu","sync_token":"x1y2z3","continuation_token":"c0ffee42"}',
    ],
    [
      "next_page_token=abc123def456ghi789&access_token=abc123def456ghi789",
      "next_page_token=abc123def456ghi789&access_token=[SECRET]",
    ],
    ['{"page_token":"p1","token":"Tr0ub4dor3xx"}', '{"page_token":"p1","token":"[SECRET]"}'],
    // `cid` is a client, a content or a correlation id far more often than a card code.
    ['{"cid":"1234"}', '{"cid":"1234"}'],
    ["cvv 123", "cvv [CVV]"],
    ['{"cvv":"123"}', '{"cvv":"[CVV]"}'],
    // A Swedish personal number starts with a date: 12-34-56 is none.
    ["123456-7897", "123456-7897"],
    ["811228-9874", "[SE_PERSONNUMMER]"],
    ["19811228-9874", "[SE_PERSONNUMMER]"],
    // A samordningsnummer adds 60 to the day.
    ["811288-9871", "[SE_PERSONNUMMER]"],
    // `uid` is a record id: its value is only an Aadhaar number when a word says so.
    ['{"uid":"234123412346"}', '{"uid":"234123412346"}'],
    ['{"aadhaar":"2341 2341 2346"}', '{"aadhaar":"[IN_AADHAAR]"}'],
    ["UIDAI 2341 2341 2346", "UIDAI [IN_AADHAAR]"],
  ];
  for (const [text, masked] of cases) assert.equal(redactText(text, policy()), masked, text);
});

test("values the rules missed: an IPv6 with one group before `::`, Maestro, more IBAN countries, emails", () => {
  const cases: [string, string][] = [
    ["host fe80::1 is up", "host [IP] is up"],
    ["addr fe80::1ff:fe23:4567:890a", "addr [IP]"],
    // A time is not an address: it has neither eight groups nor `::`.
    ["12:30 meeting at 10:30:00", "12:30 meeting at 10:30:00"],
    ["maestro 6759649826438453", "maestro [CARD]"],
    ["card 6304950600000000", "card [CARD]"],
    ["card 5000 0000 0000 0611", "card [CARD]"],
    // Only Maestro issues it, and no word says "card": a date of birth with a serial passes too.
    ["6759649826438453", "6759649826438453"],
    ["VA59001123000012345678", "[IBAN]"],
    ["BY13NBRB3600900000002Z00AB00", "[IBAN]"],
    ["IQ98NBIQ850123456789012", "[IBAN]"],
    ["SV62CENR00000000000000700025", "[IBAN]"],
    ["LY83002048000020100120361", "[IBAN]"],
    ["SC18SSCB11010000000000001497USD", "[IBAN]"],
    ["LC55HEMM000100010012001200023015", "[IBAN]"],
    ["RU0204452560040702810412345678901", "[IBAN]"],
    ["_ana@example.com", "[EMAIL]"],
    ["--ana@example.com", "--[EMAIL]"],
    ["o'brien@example.com", "[EMAIL]"],
    ["'ana@example.com'", "'[EMAIL]'"],
    ["first-last@example.com", "[EMAIL]"],
  ];
  for (const [text, masked] of cases) assert.equal(redactText(text, policy()), masked, text);
});

test("text that only looks like JSON is read as text", () => {
  const cut = '{"email":"ana@example.com","first_name":"Ana","note":"cut he';
  assert.equal(
    redactText(cut, policy()),
    '{"email":"[EMAIL]","first_name":"[NAME]","note":"cut he',
  );
  assert.equal(scanJson(cut), null);
  assert.equal(scanJson('"just a string"'), null);
});

test("`name` in a tool result next to an email is a person; a tool's own name is not", () => {
  const result = JSON.stringify({
    type: "tool_call_response",
    response: { name: "Ana Rios", email: "ana@example.com" },
  });
  assert.deepEqual(JSON.parse(redactText(result, policy())).response, {
    name: "[NAME]",
    email: "[EMAIL]",
  });
  const call = JSON.stringify({
    type: "tool_call",
    name: "find_customer",
    arguments: { query: "shoes" },
  });
  assert.equal(redactText(call, policy()), call);
});

test("an attribute map is changed in place, and counted per owner", () => {
  const span = {
    attributes: {
      "gen_ai.input.messages": JSON.stringify([
        { role: "user", parts: [{ type: "text", content: "I am ana@example.com" }] },
      ]),
      "gen_ai.usage.input_tokens": 1200,
      "server.address": "api.example.com",
      "gen_ai.tool.call.arguments": { card: "4111 1111 1111 1111", items: ["a", "b@example.com"] },
      "session.id": "ana@example.com",
    } as Record<string, unknown>,
  };
  const collector = createCollector<typeof span>();
  collector.owner(span);
  collector.map(span.attributes, { skip: new Set(["session.id"]) });
  collector.text(
    String(span.attributes["session.id"]),
    (text) => {
      span.attributes["session.id"] = text;
    },
    { key: "session.id", identity: true },
  );
  const outcome = redactCollectedSync(collector, policy());
  const counts = collector.finish();
  assert.deepEqual(JSON.parse(span.attributes["gen_ai.input.messages"] as string), [
    { role: "user", parts: [{ type: "text", content: "I am [EMAIL]" }] },
  ]);
  assert.deepEqual(span.attributes["gen_ai.tool.call.arguments"], {
    card: "[CARD]",
    items: ["a", "[EMAIL]"],
  });
  assert.equal(span.attributes["gen_ai.usage.input_tokens"], 1200);
  assert.equal(span.attributes["server.address"], "api.example.com");
  assert.match(String(span.attributes["session.id"]), /^\[EMAIL_[0-9a-f]{16}\]$/);
  assert.equal(counts.get(span), 4);
  assert.equal(outcome.counts.get("EMAIL"), 3);
  assert.equal(outcome.failed, 0);
});

test("mask styles: label, partial, hashed; a secret is a label in each", () => {
  const partial = policy({ style: "partial" });
  assert.equal(maskValue("EMAIL", "ana.rios@example.com", partial), "a***@e***.com");
  assert.equal(maskValue("CREDIT_CARD", "4111 1111 1111 1111", partial), "**** **** **** 1111");
  assert.equal(maskValue("PHONE", "+34 612 345 678", partial), "+** *** *** *78");
  assert.equal(maskValue("PERSON_NAME", "Ana María Ríos", partial), "A*** M*** R***");
  assert.equal(maskValue("IP_ADDRESS", "203.0.113.42", partial), "203.0.*.*");
  assert.equal(maskValue("ADDRESS", "Calle Mayor 12", partial), "[ADDRESS]");
  assert.equal(maskValue("CARD_CVV", "123", partial), "[CVV]");
  for (const style of ["label", "partial", "hashed"] as const) {
    assert.equal(maskValue("API_KEY", "whatever", policy({ style })), "[API_KEY]");
  }
});

test("hashed: a CVV stays a label, since its three digits could be guessed from nothing else", () => {
  assert.equal(maskValue("CARD_CVV", "123", policy({ style: "hashed" })), "[CVV]");
});

test("hashed: a value from a short list of possible ones gets no token", () => {
  const hashed = policy({ style: "hashed" });
  assert.equal(maskValue("DATE_OF_BIRTH", "1985-12-10", hashed), "[DATE_OF_BIRTH]");
  assert.equal(maskValue("CREDIT_CARD", "4111 1111 1111 1111", hashed), "[CARD]");
  assert.equal(maskValue("CARD_EXPIRY", "08/27", hashed), "[CARD_EXPIRY]");
  assert.equal(maskValue("US_SSN", "536-90-4399", hashed), "[US_SSN]");
  assert.equal(maskValue("PASSPORT", "L898902C3", hashed), "[PASSPORT]");
  assert.match(maskValue("PHONE", "+34 612 345 678", hashed), /^\[PHONE_[0-9a-f]{6}\]$/);
  // Nor as the name of a field; two of them stay two fields.
  assert.equal(
    redactText('{"4111 1111 1111 1111":1,"5555 5555 5555 4444":2}', hashed),
    '{"[CARD]":1,"[CARD]#2":2}',
  );
  // An id that groups sessions or users keeps its token.
  const attributes: Record<string, unknown> = { "user.id": "536-90-4399" };
  const collector = createCollector();
  collector.text(
    "536-90-4399",
    (text) => {
      attributes["user.id"] = text;
    },
    { identity: true },
  );
  redactCollectedSync(collector, hashed);
  collector.finish();
  assert.match(String(attributes["user.id"]), /^\[US_SSN_[0-9a-f]{16}\]$/);
});

test("hashed: one token per value and project, whatever the spelling", () => {
  const hashed = policy({ style: "hashed" });
  const token = maskValue("EMAIL", "ana@example.com", hashed);
  assert.match(token, /^\[EMAIL_[0-9a-f]{6}\]$/);
  assert.equal(maskValue("EMAIL", " Ana@Example.com ", hashed), token);
  assert.notEqual(maskValue("EMAIL", "ana@example.org", hashed), token);
  assert.notEqual(
    maskValue("EMAIL", "ana@example.com", policy({ style: "hashed", salt: "other" })),
    token,
  );
  assert.equal(
    hashedLabel("CREDIT_CARD", "4111 1111 1111 1111", "s"),
    hashedLabel("CREDIT_CARD", "4111-1111-1111-1111", "s"),
  );
  // What redaction wrote is not found again.
  assert.equal(redactText(`user ${token} card [CARD]`, hashed), `user ${token} card [CARD]`);
});

test("merge: a rule before a model, then the longer range, with no overlap left", () => {
  const finding = (over: Partial<PiiFinding>): PiiFinding => ({
    type: "EMAIL",
    start: 0,
    end: 1,
    confidence: 0.5,
    source: "rule",
    ...over,
  });
  const merged = mergeFindings([
    finding({ type: "BANK_ACCOUNT", start: 10, end: 18, confidence: 0.6 }),
    finding({ type: "CREDIT_CARD", start: 10, end: 29, confidence: 0.95 }),
    finding({ type: "PERSON_NAME", start: 0, end: 30, source: "model", confidence: 0.99 }),
    finding({ type: "PHONE", start: 40, end: 50 }),
  ]);
  assert.deepEqual(
    merged.map(({ type, start, end }) => [type, start, end]),
    [
      // What the card leaves of the name is still masked, as a name.
      ["PERSON_NAME", 0, 10],
      ["CREDIT_CARD", 10, 29],
      ["PERSON_NAME", 29, 30],
      ["PHONE", 40, 50],
    ],
  );
  assert.deepEqual(
    merged.map(({ clipped }) => clipped ?? false),
    [true, false, true, false],
  );
});

test("merge: a finding that overlaps a part of another keeps the part that is its own", () => {
  // The account number and the card share "4111 1111": the card wins it, the rest is still masked.
  const text = "account number 12345678 4111 1111 1111 1111";
  assert.equal(redactText(text, policy()), "account number [BANK_ACCOUNT] [CARD]");
  // A part of a value shows nothing of it: a label in every style.
  assert.equal(
    redactText(text, policy({ style: "partial" })),
    "account number [BANK_ACCOUNT] **** **** **** 1111",
  );
  assert.match(
    redactText(text, policy({ style: "hashed" })),
    /^account number \[BANK_ACCOUNT\] \[CARD\]$/,
  );
});

test("merge: many findings in one text are merged in one pass", () => {
  const text = "ana@example.com ".repeat(60_000);
  const start = performance.now();
  const masked = redactText(text, policy());
  const ms = performance.now() - start;
  assert.equal(masked, "[EMAIL] ".repeat(60_000));
  assert.ok(ms < 1500, `60,000 findings took ${Math.round(ms)} ms`);
});

test("a card number after 'account number' is masked once, as a card", () => {
  assert.equal(redactText("account number 4111 1111 1111 1111", policy()), "account number [CARD]");
});

test("a detector that fails for a value: the value is replaced whole, the rest is kept", async () => {
  const flaky: PiiDetector = {
    id: "flaky",
    detect: (segments) =>
      segments.map((segment) => (segment.text.includes("boom") ? { error: new Error("x") } : [])),
  };
  const values: Record<string, unknown> = { a: "boom ana@example.com", b: "bo@example.com" };
  const collector = createCollector();
  collector.value(values, () => {});
  const outcome = await redactCollected(collector, policy(), { detectors: [flaky] });
  collector.finish();
  assert.deepEqual(values, { a: REDACTION_FAILED, b: "bo@example.com" });
  assert.equal(outcome.failed, 1);
  assert.equal(outcome.errors.length, 1);
});

test("a detector that throws fails every value it was asked about; an unreachable one stops the batch", async () => {
  const broken: PiiDetector = {
    id: "broken",
    detect: () => {
      throw new Error("bug");
    },
  };
  const values: Record<string, unknown> = { a: "ana@example.com", n: 5 };
  const collector = createCollector();
  collector.value(values, () => {});
  const outcome = await redactCollected(collector, policy(), { detectors: [broken] });
  collector.finish();
  assert.deepEqual(values, { a: REDACTION_FAILED, n: REDACTION_FAILED });
  assert.equal(outcome.failed, 2);

  const down: PiiDetector = {
    id: "model",
    detect: () => Promise.reject(new PiiDetectorUnavailableError("model")),
  };
  const again = createCollector();
  again.value({ a: "ana@example.com" }, () => {});
  await assert.rejects(
    redactCollected(again, policy(), { detectors: [down] }),
    PiiDetectorUnavailableError,
  );
});

test("a second detector adds findings; the pipeline pauses between chunks", async () => {
  const names: PiiDetector = {
    id: "model",
    detect: async (segments) =>
      segments.map((segment) => {
        const start = segment.text.indexOf("Ana Rios");
        return start < 0
          ? []
          : [
              {
                type: "PERSON_NAME",
                start,
                end: start + 8,
                confidence: 0.9,
                source: "model",
              } as const,
            ];
      }),
  };
  let out = "";
  let pauses = 0;
  const collector = createCollector();
  collector.text("Ana Rios wrote from ana@example.com", (text) => {
    out = text;
  });
  const { ruleDetector } = await import("@/lib/ingest/pii/detect-rules");
  await redactCollected(collector, policy(), {
    detectors: [ruleDetector, names],
    pause: () => {
      pauses++;
    },
  });
  collector.finish();
  assert.equal(out, "[NAME] wrote from [EMAIL]");
  assert.equal(pauses, 1);
});

test("preview: the masked text in parts, each found value with its type", () => {
  const preview = previewRedaction(
    'Mail ana@example.com. {"user_city": "Madrid"} and {"result":"{\\"phone\\":\\"+34 612 345 678\\"}"}',
    policy({ strict: true }),
  );
  assert.deepEqual(
    preview.parts.filter((part) => part.type).map((part) => [part.type, part.text]),
    [
      ["EMAIL", "[EMAIL]"],
      ["CITY", "[CITY]"],
      ["PHONE", "[PHONE]"],
    ],
  );
  assert.deepEqual(preview.counts, [
    { type: "EMAIL", count: 1 },
    { type: "PHONE", count: 1 },
    { type: "CITY", count: 1 },
  ]);
  assert.equal(
    preview.parts.map((part) => part.text).join(""),
    'Mail [EMAIL]. {"user_city": "[CITY]"} and {"result":"{\\"phone\\":\\"[PHONE]\\"}"}',
  );
});

test("a project's choice: the template, and only the switches that differ from it", () => {
  const selection = { preset: "standard", overrides: { EMAIL: false, API_KEY: false } } as const;
  const types = selectedTypes(selection);
  assert.ok(
    !types.has("EMAIL") && !types.has("API_KEY") && types.has("IBAN") && types.has("PHONE"),
  );
  assert.equal(types.size, PII_TYPE_IDS.length - 2);
  assert.deepEqual(overridesFor("standard", types), { EMAIL: false, API_KEY: false });
  assert.deepEqual(overridesFor("standard", selectedTypes({ ...selection, overrides: {} })), {});
  // Strict mode, a digit-only ID on its check digit alone, is not offered.
  assert.equal(
    policyOf({ preset: "standard", overrides: {}, maskStyle: "hashed" }, "s").strict,
    false,
  );
});

test("an object nested past the limit is replaced whole; the batch and its siblings go on", async () => {
  const nest = (levels: number, inner: unknown) => {
    let value = inner;
    for (let i = 0; i < levels; i++) value = { a: value };
    return value;
  };
  const leaf = (value: unknown, levels: number) => {
    let at = value;
    for (let i = 0; i < levels; i++) at = (at as { a: unknown }).a;
    return at;
  };
  // At the limit, a value is still read and masked.
  const within: Record<string, unknown> = { x: nest(MAX_NESTING, "ana@example.com") };
  const kept = createCollector();
  kept.map(within);
  assert.equal(redactCollectedSync(kept, policy()).failed, 0);
  kept.finish();
  assert.equal(leaf(within.x, MAX_NESTING), "[EMAIL]");

  // Far past it (deep enough to overflow the stack before), the deep part becomes the marker.
  for (const levels of [MAX_NESTING + 1, 20_000]) {
    const attributes: Record<string, unknown> = {
      x: nest(levels, "ana@example.com"),
      y: "bob@example.com",
      z: [nest(levels, ["+14155552671"])],
    };
    const collector = createCollector();
    collector.map(attributes);
    const outcome = await redactCollected(collector, policy());
    collector.finish();
    assert.equal(outcome.failed, 2, String(levels));
    assert.equal(leaf(attributes.x, MAX_NESTING), REDACTION_FAILED);
    assert.equal(attributes.y, "[EMAIL]");
    assert.equal(leaf((attributes.z as unknown[])[0], MAX_NESTING - 1), REDACTION_FAILED);
    assert.equal(JSON.stringify(attributes).includes("example.com"), false);
    assert.equal(JSON.stringify(attributes).includes("4155552671"), false);
  }
});

test("HMAC-SHA-256: the RFC 4231 values, and the platform's digest for any key and text", () => {
  // RFC 4231, test cases 1 and 2.
  assert.equal(
    hmacSha256Hex("\u000b".repeat(20), "Hi There"),
    "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
  );
  assert.equal(
    hmacSha256Hex("Jefe", "what do ya want for nothing?"),
    "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
  );
  // A key longer than a block is hashed first; an empty key and text work too.
  for (const [key, text] of [
    ["k".repeat(131), "a long key"],
    ["", ""],
    ["key", "é".repeat(300)],
    ["s".repeat(64), "a key of exactly one block"],
  ]) {
    assert.equal(hmacSha256Hex(key, text), createHmac("sha256", key).update(text).digest("hex"));
  }
});

test("a token needs the deployment's secret: the database's salt alone cannot make it", () => {
  const value = "ana@example.com";
  const key = piiHashKey("salt-of-project", "deployment-secret");
  assert.ok(key);
  const token = hashedLabel("EMAIL", value, key, true);
  assert.match(token, /^\[EMAIL_[0-9a-f]{16}\]$/);
  // The same value in the same project: the same token, so grouping by user still works.
  assert.equal(hashedLabel("EMAIL", " ANA@example.com ", key, true), token);
  // Another project, or another secret: another token.
  assert.notEqual(
    hashedLabel("EMAIL", value, piiHashKey("other-salt", "deployment-secret"), true),
    token,
  );
  assert.notEqual(
    hashedLabel("EMAIL", value, piiHashKey("salt-of-project", "other-secret"), true),
    token,
  );
  // A guess made with what the database holds (the salt) does not match.
  const guess = sha256Hex(`salt-of-project\u0000EMAIL\u0000${value}`).slice(0, 16);
  assert.notEqual(token, `[EMAIL_${guess}]`);
  // No secret: no token, the label alone, in every style and for a project's own rule.
  assert.equal(piiHashKey("salt-of-project", null), null);
  assert.equal(hashedLabel("EMAIL", value, null, true), "[EMAIL]");
  assert.equal(maskValue("EMAIL", value, { style: "hashed", salt: null }), "[EMAIL]");
  const masked = redactText(
    '{"seen": {"ana@example.com": 1, "bo@example.com": 2}}',
    policy({ salt: null, style: "hashed" }),
  );
  // Two names that both became the label stay two fields, and a name already there is kept.
  assert.deepEqual(Object.keys((JSON.parse(masked) as { seen: object }).seen), [
    "[EMAIL]",
    "[EMAIL]#2",
  ]);
  assert.equal(
    redactText('{"ana@example.com":1,"[EMAIL]":0}', policy({ salt: null })),
    '{"[EMAIL]#2":1,"[EMAIL]":0}',
  );
  const object: Record<string, unknown> = { "ana@example.com": 1, "bo@example.com": 2 };
  const collector = createCollector();
  collector.value(object, () => {});
  redactCollectedSync(collector, policy({ salt: null }));
  collector.finish();
  assert.deepEqual(Object.keys(object), ["[EMAIL]", "[EMAIL]#2"]);
});

test("an escaped character and a full-width one are read as what they stand for, and masked in place", () => {
  const cases: [string, string][] = [
    // JSON after prose is not opened as JSON, so its escapes stay in the text.
    [
      'The tool said: {"email":"ana\\u0040example.com","note":"x"} then stopped',
      'The tool said: {"email":"[EMAIL]","note":"x"} then stopped',
    ],
    ["Write to ana\\u0040example.com please", "Write to [EMAIL] please"],
    // Full-width forms, as Japanese, Chinese and Korean input methods type them.
    ["Card ４１１１ １１１１ １１１１ １１１１ was charged", "Card [CARD] was charged"],
    ["mail ａｎａ＠ｅｘａｍｐｌｅ．ｃｏｍ now", "mail [EMAIL] now"],
    ["Phone ＋３４ ６１２ ３４５ ６７８", "Phone [PHONE]"],
    // A pair of escapes for one character keeps the offsets after it right.
    ["emoji \\ud83d\\ude00 and ana@example.com", "emoji \\ud83d\\ude00 and [EMAIL]"],
  ];
  for (const [text, masked] of cases) assert.equal(redactText(text, policy()), masked, text);
  // An escaped backslash is text: what follows it is not an escape. Text in other scripts stays.
  for (const text of ["path C:\\\\u0040notanescape", "日本語のテキストです", "ana\\u0040"]) {
    assert.equal(redactText(text, policy()), text);
  }
});
