import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CUSTOM_LIMITS,
  checkCustomRules,
  type PiiCustomRule,
  readCustomRules,
} from "@/lib/ingest/pii/custom-rules";
import { policyOf } from "@/lib/ingest/pii/presets";
import { previewRedaction, redactText } from "@/lib/ingest/pii/redact";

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
    [[{ kind: "fields", label: "EMAIL", values: ["a"] }], /built-in/],
    [[{ kind: "fields", label: "A".repeat(33), values: ["a"] }], /label/],
    [
      [
        { kind: "fields", label: "SAME", values: ["a"] },
        { kind: "terms", label: "SAME", values: ["bb"] },
      ],
      /twice/,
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

test("a stored list is read without trust: a rule that is no longer valid is dropped", () => {
  assert.deepEqual(readCustomRules(null), []);
  assert.deepEqual(readCustomRules([RULES[0], { kind: "regex", values: ["x"] }, RULES[2]]), [
    RULES[0],
    RULES[2],
  ]);
});
