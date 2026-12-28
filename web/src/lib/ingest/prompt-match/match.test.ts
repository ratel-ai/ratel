import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_SYSTEM_CHARS,
  matchPrompt,
  normalizePromptText,
  type PromptCandidate,
  preparePromptCandidates,
} from "./match";

const SUPPORT_V1 = "You are the support agent of Acme. Answer in two sentences.";
const SUPPORT_V2 = `${SUPPORT_V1} Always cite the order id.`;
const BILLING = "You are the billing agent of Acme. Never refund more than $50.";

const at = (day: number) => new Date(Date.UTC(2026, 11, day));

const versions: PromptCandidate[] = [
  { name: "support", version: 1, candidateId: null, text: SUPPORT_V1, createdAt: at(1) },
  { name: "support", version: 2, candidateId: null, text: SUPPORT_V2, createdAt: at(2) },
  { name: "billing", version: 4, candidateId: null, text: BILLING, createdAt: at(3) },
];

const match = (system: string, candidates = versions) =>
  matchPrompt(system, preparePromptCandidates(candidates));

test("whitespace never decides a match: runs of spaces, tabs and new lines are one space", () => {
  assert.equal(normalizePromptText("  You are\n\n the\tagent.  "), "You are the agent.");
  assert.deepEqual(match(SUPPORT_V1.replaceAll(" ", "\n  ")), { name: "support", version: 1 });
});

test("a version matches when its text is inside the system text, with the run's own text around it", () => {
  assert.deepEqual(match(`Today is Monday.\n${BILLING}\nThe user is Ada.`), {
    name: "billing",
    version: 4,
  });
});

test("the longest match wins: a version that extends an older one is the one that ran", () => {
  assert.deepEqual(match(SUPPORT_V2), { name: "support", version: 2 });
  assert.deepEqual(match(SUPPORT_V1), { name: "support", version: 1 });
});

test("a prompt with variables matches with the SDK's values in their place", () => {
  const template = [
    {
      name: "greeter",
      version: 2,
      candidateId: null,
      text: "You help {{customer}} with order {{ order_id }}. Be kind and brief.",
      createdAt: at(1),
    },
  ];
  assert.deepEqual(match("You help Ada Lovelace with order 42.\nBe kind and brief.", template), {
    name: "greeter",
    version: 2,
  });
  assert.equal(match("You help Ada with order 42. Be rude.", template), null);
  // The literal parts must come in the template's order.
  assert.equal(match("Be kind and brief. You help Ada with order 42.", template), null);
});

test("the same text in two versions of one prompt is the most recent version", () => {
  const republished = [
    ...versions,
    { name: "support", version: 3, candidateId: null, text: SUPPORT_V1, createdAt: at(5) },
  ];
  assert.deepEqual(match(SUPPORT_V1, republished), { name: "support", version: 3 });
});

test("a candidate with the same text as a published version: the published version ran", () => {
  const copy = [
    ...versions,
    { name: "support", version: null, candidateId: "cand-1", text: SUPPORT_V2, createdAt: at(9) },
  ];
  assert.deepEqual(match(SUPPORT_V2, copy), { name: "support", version: 2 });
});

test("a variable left empty still matches: the spaces around it do not count", () => {
  const optional = [
    {
      name: "greeter",
      version: 1,
      candidateId: null,
      text: "You help customers. {{extra}} Answer in two sentences.",
      createdAt: at(1),
    },
  ];
  assert.deepEqual(match("You help customers. Answer in two sentences.", optional), {
    name: "greeter",
    version: 1,
  });
});

test("the same longest text in two prompts is ambiguous: no match", () => {
  const twins = [
    ...versions,
    { name: "support-eu", version: 1, candidateId: null, text: SUPPORT_V2, createdAt: at(4) },
  ];
  assert.equal(match(SUPPORT_V2, twins), null);
});

test("a candidate that is not published matches as a candidate, with no version", () => {
  const draft = `${SUPPORT_V2} Never promise a date.`;
  const candidates = [
    ...versions,
    { name: "support", version: null, candidateId: "cand-1", text: draft, createdAt: at(6) },
  ];
  assert.deepEqual(match(draft, candidates), {
    name: "support",
    version: null,
    candidateId: "cand-1",
  });
});

test("no match: other text, a text too short to tell, or nothing to match against", () => {
  assert.equal(match("You are a pirate."), null);
  assert.equal(
    match("Be brief. Answer.", [
      { name: "tiny", version: 1, candidateId: null, text: "Be brief.", createdAt: at(1) },
    ]),
    null,
  );
  assert.equal(match(SUPPORT_V1, []), null);
  assert.equal(match("", versions), null);
});

test("the system text is read up to a bound: a version past it does not match", () => {
  const filler = "x".repeat(MAX_SYSTEM_CHARS);
  assert.equal(match(`${filler} ${BILLING}`), null);
  assert.deepEqual(match(`${BILLING} ${filler}`), { name: "billing", version: 4 });
});
