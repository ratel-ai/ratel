import assert from "node:assert/strict";
import { test } from "node:test";
import { playbookSection, recordedSection, variantText, withoutPlaybook } from "./playbook";
import { systemOf } from "./recorded-prompt";
import type { Playbook } from "./types";

const BASE = "You are the agent of {{company}}. Be {{tone}}.";
const replace = (recorded: string, base: string, candidate: string | null) =>
  systemOf(recorded, { live: base, served: [base] }, candidate);
const playbook = (...texts: string[]): Playbook => ({
  items: texts.map((text, at) => ({ id: `ace-${at}`, text, helpful: 0, harmful: 0 })),
});

test("the candidate takes the place of the Catalog text, with the values and the text around it", () => {
  assert.deepEqual(
    replace(
      "Rules.\nYou are the agent of Acme $& Co. Be kind.\nToday is Monday.",
      BASE,
      "Be {{tone}} for {{company}}.",
    ),
    { text: "Rules.\nBe kind for Acme $& Co.\nToday is Monday.", found: true },
  );
});

test("a variable at the end takes the rest of the recorded prompt", () => {
  assert.deepEqual(replace("Help Ada Lovelace", "Help {{name}}", "Assist {{name}} now"), {
    text: "Assist Ada Lovelace now",
    found: true,
  });
});

test("a recorded prompt without the Catalog text is replaced whole, and stays with no candidate", () => {
  const cases: Array<[recorded: string, base: string]> = [
    ["Another prompt.", BASE],
    ["", BASE],
    ["a b", "{{x}}{{y}}"],
    ["You are Ada, not Bob.", "You are {{name}}, not {{name}}."],
  ];
  for (const [recorded, base] of cases) {
    assert.deepEqual(replace(recorded, base, "New."), { text: "New.", found: false }, base);
    assert.deepEqual(replace(recorded, base, null), { text: recorded, found: false }, base);
  }
});

test("a trace of an older version gets the live prompt, also when one version starts with another", () => {
  const [first, second, live] = ["You help.", "You help. Be kind.", "You help. Be brief."];
  const prompt = { live, served: [first, second, live] };
  for (const old of [first, second, live]) {
    assert.deepEqual(systemOf(`${old}\nIt is Monday.`, prompt, null), {
      text: `${live}\nIt is Monday.`,
      found: true,
    });
  }
  // The live version can be the short one, after a rollback.
  assert.equal(systemOf(second, { ...prompt, live: first }, null).text, first);
  assert.equal(systemOf(first, prompt, "New.").text, "New.");
});

test("a playbook that a trace has already is taken out, and the text around it stays", () => {
  const section = playbookSection(playbook("Say the date.", "Ask\nfirst.")) ?? "";
  assert.equal(recordedSection(`You help.\n\n${section}`), section.trimEnd());
  assert.equal(withoutPlaybook(`You help.\n\n${section}`), "You help.");
  assert.equal(withoutPlaybook(`You help.\n\n${section.trimEnd()}`), "You help.");
  assert.equal(
    withoutPlaybook(`You help.\n\n${section}\nToday is Monday.`),
    "You help.\n\nToday is Monday.",
  );
  assert.equal(recordedSection("## Playbook\n\nOur own."), null);
  assert.equal(withoutPlaybook("## Playbook\n\nOur own."), "## Playbook\n\nOur own.");
});

test("a variant keeps the live part that it does not change, and an empty playbook takes it away", () => {
  const live = { baseText: "You help.", basePlaybook: playbook("Say the date.") };
  const text = (prompt: string | null, lessons: Playbook | null) =>
    variantText(live, { prompt: prompt === null ? null : { text: prompt }, playbook: lessons });
  assert.match(text(null, null), /^You help\.\n\n## Playbook[\s\S]*- Say the date\.\n$/);
  assert.match(text("New.", null), /^New\.\n\n## Playbook[\s\S]*- Say the date\.\n$/);
  const next = text(null, playbook("Say the price."));
  assert.ok(next.includes("price") && !next.includes("date"));
  assert.equal(text(null, playbook()), "You help.");
});
