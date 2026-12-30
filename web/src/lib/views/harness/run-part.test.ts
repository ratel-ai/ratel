import assert from "node:assert/strict";
import { test } from "node:test";
import { playbookSection } from "./playbook";
import { methodOf, partOfRun, promptBase } from "./run-part";

const PROMPT = "You are the support agent of a shop.";
const times = (count: number, text: (at: number) => string | null) =>
  Array.from({ length: count }, (_, at) => text(at));
const textOf = (base: ReturnType<typeof promptBase>) =>
  base.ok ? (base.baseText ?? null) : base.code;

test("the part says the method, and an older run says its part with its method", () => {
  assert.deepEqual([methodOf("prompt"), methodOf("playbook")], ["gepa", "ace"]);
  assert.equal(partOfRun({ part: "playbook", methods: ["ace"] }), "playbook");
  assert.equal(partOfRun({ part: null, methods: ["ace"] }), "playbook");
  assert.equal(partOfRun({ part: null, methods: ["gepa", "ace"] }), "prompt");
  assert.equal(partOfRun({ part: null, methods: [] }), null);
});

test("a Catalog prompt is the base of both parts, also when the project's own agent runs the cases", () => {
  for (const part of ["prompt", "playbook"] as const) {
    for (const systems of [null, times(3, (at) => `Another prompt, number ${at}.`)]) {
      assert.deepEqual(promptBase(part, "support", systems), { ok: true, note: null });
    }
  }
});

test("a prompt that 80% of the cases share is the base, with the text around it left out", () => {
  const systems = [
    ...times(2, () => PROMPT),
    ...times(6, (at) => `${PROMPT}\nToday is day ${at}.`),
    ...times(2, (at) => `A second agent, number ${at}.`),
  ];
  const base = promptBase("prompt", null, systems);
  assert.equal(textOf(base), PROMPT);
  assert.match((base.ok && base.note) || "", /8 of 10 cases/);
  assert.equal(textOf(promptBase("playbook", null, systems)), PROMPT);
  // One case more without it, and it is under 80%.
  assert.equal(textOf(promptBase("prompt", null, [...systems, null])), "no_shared_prompt");
  assert.equal(textOf(promptBase("playbook", null, [...systems, null])), null);
});

test("the longest shared text wins, and a live playbook in the traces is no part of it", () => {
  const long = `${PROMPT} Be kind.`;
  const lesson = { id: "a", text: "Say the date.", helpful: 0, harmful: 0 };
  const section = playbookSection({ items: [lesson] });
  const systems = [PROMPT, ...times(9, () => `${long}\n\n${section}`)];
  assert.equal(textOf(promptBase("prompt", null, systems)), long);
});

test("with no prompt to rewrite, a prompt run is refused and points to the playbook", () => {
  for (const [systems, code] of [
    [times(5, () => null), "no_recorded_prompt"],
    [times(5, () => " "), "no_recorded_prompt"],
    [times(5, (at) => `The prompt of the user ${at}, who is new.`), "no_shared_prompt"],
    [times(5, () => "Be brief."), "no_shared_prompt"],
  ] as const) {
    const refused = promptBase("prompt", null, systems);
    assert.ok(!refused.ok);
    assert.equal(refused.code, code);
    assert.match(refused.message, /Improve the playbook instead/);
    assert.deepEqual(promptBase("playbook", null, systems), { ok: true, note: null });
  }
  assert.equal(
    textOf(
      promptBase(
        "prompt",
        "support",
        times(5, () => null),
      ),
    ),
    "no_recorded_prompt",
  );
});
