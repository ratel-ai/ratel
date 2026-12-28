import assert from "node:assert/strict";
import { test } from "node:test";
import { createCollector } from "@/lib/ingest/pii/collect";
import {
  CUSTOM_LIMITS,
  checkCustomRules,
  type PiiCustomRule,
  readCustomRules,
} from "@/lib/ingest/pii/custom-rules";
import { policyOf } from "@/lib/ingest/pii/presets";
import { previewRedaction, redactCollectedSync, redactText } from "@/lib/ingest/pii/redact";

const RULES: PiiCustomRule[] = [
  { kind: "fields", label: "POLICY_NUMBER", values: ["policy_number", "*_policy_id"] },
  { kind: "terms", label: "PROJECT", values: ["Project Falcon", "Bluebird"] },
  { kind: "allow", values: ["support@acme.example", "Acme Travel"] },
];

/** The template with every built-in type, and the project's own rules. */
const policy = (rules: PiiCustomRule[] = RULES, maskStyle: "label" | "hashed" = "label") =>
  policyOf({ preset: "standard", overrides: {}, maskStyle, rules }, "salt");

test("a field rule masks the whole value of the field, in every spelling of its name", () => {
  for (const key of ["policy_number", "policyNumber", "policy-number", "PolicyNumber"]) {
    assert.equal(
      redactText(JSON.stringify({ [key]: "PX-2231-99", plan: "gold" }), policy()),
      JSON.stringify({ [key]: "[POLICY_NUMBER]", plan: "gold" }),
      key,
    );
  }
  // Nested, and as the last part of a dotted name.
  assert.equal(
    redactText('{"claim":{"policy_number":"PX-1"},"claim.policy_number":"PX-2"}', policy()),
    '{"claim":{"policy_number":"[POLICY_NUMBER]"},"claim.policy_number":"[POLICY_NUMBER]"}',
  );
  // `*_policy_id` is a name's ending: `home_policy_id` and `policy_id` alone, not `policy_ids`.
  assert.equal(
    redactText('{"home_policy_id":"H-1","policy_id":"H-2","policy_ids":"H-3"}', policy()),
    '{"home_policy_id":"[POLICY_NUMBER]","policy_id":"[POLICY_NUMBER]","policy_ids":"H-3"}',
  );
  // JSON inside text that is not JSON as a whole: a message around a tool result.
  assert.equal(
    redactText(
      'Found it: {"policy_number":"PX-2231","home_policy_id":"H-1","plan":"gold"} ok',
      policy(),
    ),
    'Found it: {"policy_number":"[POLICY_NUMBER]","home_policy_id":"[POLICY_NUMBER]","plan":"gold"} ok',
  );
  // A number counts: the project named the field. An empty value is left.
  assert.equal(
    redactText('{"policy_number":4411,"policyNumber":""}', policy()),
    '{"policy_number":"[POLICY_NUMBER]","policyNumber":""}',
  );
  // And as a span attribute that is a number, not text.
  const attributes: Record<string, unknown> = { policy_number: 998877, "claim.count": 998877 };
  const collector = createCollector();
  collector.map(attributes);
  redactCollectedSync(collector, policy());
  collector.finish();
  assert.deepEqual(attributes, { policy_number: "[POLICY_NUMBER]", "claim.count": 998877 });
});

test("a field rule wins over what the built-in rules leave readable", () => {
  const rules: PiiCustomRule[] = [
    {
      kind: "fields",
      label: "HIDDEN",
      values: ["full name", "display name", "mobile", "nextToken"],
    },
  ];
  const sent = {
    full_name: "acme/shop",
    displayName: "TikTok Ads",
    mobile: 125000,
    nextToken: "ab",
  };
  const hidden = Object.fromEntries(Object.keys(sent).map((key) => [key, "[HIDDEN]"]));
  assert.deepEqual(JSON.parse(redactText(JSON.stringify(sent), policy(rules))), hidden);
  // The whole value, also where a built-in rule finds a part of it.
  assert.equal(
    redactText('{"display_name":"Ana, ana@example.com, Madrid"}', policy(rules)),
    '{"display_name":"[HIDDEN]"}',
  );
  assert.equal(
    redactText('Got {"display_name":"TikTok Ads"} ok', policy(rules)),
    'Got {"display_name":"[HIDDEN]"} ok',
  );
});

test("a words rule masks whole words in any case, and a phrase across spaces and dashes", () => {
  assert.equal(
    redactText("Status of project falcon and PROJECT-FALCON for Bluebird.", policy()),
    "Status of [PROJECT] and [PROJECT] for [PROJECT].",
  );
  // Only whole words.
  assert.equal(
    redactText("Bluebirds and Falconry, project falconer", policy()),
    "Bluebirds and Falconry, project falconer",
  );
  // In JSON too, and only the word.
  assert.equal(
    redactText('{"note":"ship Bluebird today"}', policy()),
    '{"note":"ship [PROJECT] today"}',
  );
});

test("a never-mask value stays readable even when a built-in rule finds it", () => {
  assert.equal(
    redactText("Write to support@acme.example or ana.rios@example.com", policy()),
    "Write to support@acme.example or [EMAIL]",
  );
  assert.equal(
    redactText('{"name":"Acme Travel","email":"ana.rios@example.com"}', policy()),
    '{"name":"Acme Travel","email":"[EMAIL]"}',
  );
  // Any case, and surrounding spaces do not matter.
  assert.equal(
    redactText('{"name":"  ACME travel ","email":"ana.rios@example.com"}', policy()),
    '{"name":"  ACME travel ","email":"[EMAIL]"}',
  );
});

test("the label is the mask in every style, with a token in the hashed style", () => {
  const hashed = redactText('{"policy_number":"PX-1","other":"Bluebird"}', policy(RULES, "hashed"));
  assert.match(
    hashed,
    /^\{"policy_number":"\[POLICY_NUMBER_[0-9a-f]{6}\]","other":"\[PROJECT_[0-9a-f]{6}\]"\}$/,
  );
  // The preview marks a project's rule as its own kind.
  const preview = previewRedaction('{"policy_number":"PX-1"}', policy());
  const marked = preview.parts.find((part) => part.type);
  assert.deepEqual(
    [marked?.type, marked?.text, marked?.label],
    ["CUSTOM", "[POLICY_NUMBER]", "POLICY_NUMBER"],
  );
});

test("no rules: nothing changes", () => {
  const text = '{"policy_number":"PX-1","note":"Bluebird"}';
  assert.equal(redactText(text, policy([])), text);
});

test("rules are checked on Save: kinds, labels, values and limits", () => {
  assert.deepEqual(checkCustomRules(RULES), { ok: true, rules: RULES });
  // Values are trimmed, and blank or repeated lines dropped.
  assert.deepEqual(
    checkCustomRules([
      { kind: "terms", label: "PROJECT", values: [" Bluebird ", "", "bluebird", "Falcon"] },
    ]),
    { ok: true, rules: [{ kind: "terms", label: "PROJECT", values: ["Bluebird", "Falcon"] }] },
  );
  const refused: [unknown, RegExp][] = [
    ["rules", /list/],
    [[{ kind: "regex", label: "X", values: ["a"] }], /kind/],
    [[{ kind: "fields", label: "policy number", values: ["a"] }], /label/],
    [[{ kind: "fields", label: "CUSTOM", values: ["a"] }], /reserved/],
    [[{ kind: "fields", label: "REDACTION_FAILED", values: ["a"] }], /reserved/],
    [[{ kind: "fields", label: "A".repeat(33), values: ["a"] }], /label/],
    [
      [
        { kind: "terms", label: "SAME", values: ["aa"] },
        { kind: "terms", label: "SAME", values: ["bb"] },
      ],
      /twice for one kind/,
    ],
    [[{ kind: "fields", label: "X", values: [] }], /value/],
    [[{ kind: "fields", label: "X", values: ["a=b"] }], /field name/],
    [[{ kind: "terms", label: "X", values: ["!"] }], /two letters/],
    [
      [{ kind: "terms", label: "X", values: ["x".repeat(CUSTOM_LIMITS.valueChars + 1)] }],
      /characters/,
    ],
    [
      [
        {
          kind: "terms",
          label: "X",
          values: Array.from({ length: CUSTOM_LIMITS.values + 1 }, (_, i) => `term${i}`),
        },
      ],
      /values/,
    ],
    [
      Array.from({ length: CUSTOM_LIMITS.rules + 1 }, (_, i) => ({
        kind: "terms",
        label: `R${i}`,
        values: ["word"],
      })),
      /rules/,
    ],
    [[{ kind: "allow", values: ["x"], extra: 1 }], /invalid/],
  ];
  for (const [raw, error] of refused) {
    const result = checkCustomRules(raw);
    assert.ok(
      !result.ok && error.test(result.error),
      `${JSON.stringify(raw).slice(0, 80)}: ${result.ok ? "kept" : result.error}`,
    );
  }
});

test("one label holds a rule of each kind: words, field names and patterns", () => {
  const shared = checkCustomRules([
    { kind: "terms", label: "ACCOUNT_ID", values: ["Project Falcon"] },
    { kind: "fields", label: "ACCOUNT_ID", values: ["account_id"] },
    { kind: "patterns", label: "ACCOUNT_ID", values: ["rtl_[0-9]{12}"] },
  ]);
  assert.ok(shared.ok);
});

test("a stored list is read without trust: a rule that is no longer valid is dropped", () => {
  assert.deepEqual(readCustomRules(null), []);
  assert.deepEqual(readCustomRules([RULES[0], { kind: "regex", values: ["x"] }, RULES[2]]), [
    RULES[0],
    RULES[2],
  ]);
});

const ACCOUNT: PiiCustomRule = { kind: "patterns", label: "ACCOUNT_ID", values: ["rtl_[0-9]{12}"] };

test("a pattern rule masks what its regex matches, in text, in JSON and in a number", () => {
  const rules = [
    ACCOUNT,
    { kind: "patterns" as const, label: "ORDER", values: ["(?i)ord-[0-9]{5}"] },
  ];
  assert.equal(
    redactText("Account rtl_204816390527 and ORD-48213, not rtl_2048", policy(rules)),
    "Account [ACCOUNT_ID] and [ORDER], not rtl_2048",
  );
  assert.equal(
    redactText(JSON.stringify({ note: "see rtl_204816390527", order: "ord-48213" }), policy(rules)),
    JSON.stringify({ note: "see [ACCOUNT_ID]", order: "[ORDER]" }),
  );
  const digits = { kind: "patterns" as const, label: "MEMBER", values: ["^9[0-9]{7}$"] };
  const stored = JSON.parse(redactText('{"member":91234567,"count":3}', policy([digits])));
  assert.equal(stored.member, "[MEMBER]");
  assert.equal(stored.count, 3);
  // Positions are counted as JavaScript counts them, after an emoji too.
  assert.equal(redactText("😀 rtl_204816390527 ok", policy([ACCOUNT])), "😀 [ACCOUNT_ID] ok");
});

test("a pattern that would stall a backtracking engine runs in linear time", () => {
  const evil = { kind: "patterns" as const, label: "EVIL", values: ["(a+)+$", "(x|x)*y"] };
  const text = `${"a".repeat(50_000)}b ${"x".repeat(50_000)}`;
  const started = performance.now();
  redactText(text, policy([evil]));
  assert.ok(performance.now() - started < 2_000, "RE2 does not backtrack");
});

test("two patterns that differ only by case are two patterns; two words that do are one", () => {
  const checked = checkCustomRules([
    { kind: "patterns", label: "CODE", values: ["\\d{4}-X", "\\D{4}-X", "\\d{4}-X", " \\D{4}-X "] },
    { kind: "terms", label: "PROJECT", values: ["Bluebird", "bluebird", "BLUEBIRD"] },
  ]);
  assert.ok(checked.ok);
  if (!checked.ok) return;
  assert.deepEqual(checked.rules[0].values, ["\\d{4}-X", "\\D{4}-X"]);
  assert.deepEqual(checked.rules[1].values, ["Bluebird"]);
  // Both patterns run: digits and letters before the mark.
  assert.equal(
    redactText("codes 1234-X and abcd-X", policy(checked.rules)),
    "codes [CODE] and [CODE]",
  );
});

test("patterns are checked on Save: RE2 syntax, no empty match, length and count", () => {
  const one = (values: string[]) => checkCustomRules([{ kind: "patterns", label: "X_ID", values }]);
  assert.ok(one(["rtl_[0-9]{12}", "(?i)codename\\s+[a-z]+"]).ok);
  for (const [values, why] of [
    [["(a)\\1"], /not a pattern Ratel can run.*RE2 syntax/],
    [["foo(?=bar)"], /not a pattern Ratel can run/],
    [["rtl_[0-9"], /not a pattern Ratel can run/],
    [["a*"], /matches empty text/],
    [[`x${"y".repeat(CUSTOM_LIMITS.patternChars)}`], /longer than 200 characters/],
    [
      Array.from({ length: CUSTOM_LIMITS.patterns + 1 }, (_, i) => `id_${i}[0-9]+`),
      /at most 10 patterns/,
    ],
  ] as const) {
    const result = one([...values]);
    assert.ok(
      !result.ok && why.test(result.error),
      `${values[0]}: ${result.ok ? "ok" : result.error}`,
    );
  }
  // A stored list past the limit keeps its first patterns.
  const stored = readCustomRules([
    {
      kind: "patterns",
      label: "A_ID",
      values: Array.from({ length: 8 }, (_, i) => `a${i}_[0-9]+`),
    },
    {
      kind: "patterns",
      label: "B_ID",
      values: Array.from({ length: 8 }, (_, i) => `b${i}_[0-9]+`),
    },
  ]);
  assert.deepEqual(
    stored.map((rule) => rule.values.length),
    [8, 2],
  );
});

test("the preview marks a pattern's match with its label", () => {
  const { parts } = previewRedaction("Account rtl_204816390527 is late", policy([ACCOUNT]));
  assert.deepEqual(
    parts.map((part) => [part.text, part.label ?? null, part.original ?? null]),
    [
      ["Account ", null, null],
      ["[ACCOUNT_ID]", "ACCOUNT_ID", "rtl_204816390527"],
      [" is late", null, null],
    ],
  );
});
