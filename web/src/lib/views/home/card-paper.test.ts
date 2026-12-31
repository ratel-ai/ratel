import assert from "node:assert/strict";
import { test } from "node:test";
import { cardPaper, cardPictogram, hasPicture, PICTOGRAMS, setupPaper } from "./card-paper";
import type { NeedsYouCard } from "./needs-you";

type Input = Parameters<typeof cardPaper>[0] & Parameters<typeof hasPicture>[0];
const card = (over: Partial<NeedsYouCard> = {}): Input => ({
  kind: "notification",
  status: "open",
  severity: "low",
  why: null,
  evidence: [],
  action: null,
  origin: null,
  visual: null,
  ...over,
});
const call = (operationId: string, params: Record<string, unknown> = {}) =>
  card({ kind: "proposal", action: { operationId, params } });
const asked = { kind: "request", text: "Why?", by: null, at: "2026-12-01T00:00:00Z" } as const;
const widget = (chart?: string): NeedsYouCard["visual"] => [
  {
    type: "widget",
    definition: {
      title: "Latency",
      query: { kind: "metric", measures: [{}] },
      ...(chart && { chart }),
    },
  },
];
const fix = {
  fixId: "prompt:1",
  kindLabel: "Edit a prompt",
  task: null,
  stage: { code: "ready", label: "Ready to apply", tone: "ready" },
  attention: [],
  live: null,
  eval: null,
  handoff: null,
} satisfies NeedsYouCard["fix"];
const tested = {
  caption: "Eval",
  before: 1,
  after: 2,
  total: 2,
  fixed: 1,
  regressed: 0,
  cells: [],
  more: 2,
};
const setup = (step: string, hasRun = true): NeedsYouCard["setup"] => ({
  id: step,
  label: "Open",
  href: "/",
  step,
  topic: ["Setup"],
  hasRun,
});

test("a card's paper says what it is about", () => {
  const expected: [Input, ReturnType<typeof cardPaper>][] = [
    [call("edit_prompt"), "indigo"],
    [call("change_agent_memory"), "indigo"],
    [{ ...call("decide_fix_request"), fix }, "indigo"],
    // The fix could not be read: the card still names it.
    [{ ...call("decide_fix_request"), visual: [{ type: "fix", fixId: "f" }] }, "indigo"],
    [
      { ...call("decide_fix_request"), fix: { ...fix, handoff: { label: "Copy", text: "x" } } },
      "evergreen",
    ],
    [call("decide_fix_request", { outcome: "handed_off" }), "evergreen"],
    [call("repository_link"), "evergreen"],
    [call("change_dashboard"), "teal"],
    [call("change_scorer"), "teal"],
    [card({ visual: widget() }), "teal"],
    [card({ origin: asked }), "cream"],
    [card({ origin: asked, visual: widget() }), "cream"],
    [call("something_new"), "cream"],
    [card(), "night"],
    [card({ visual: [{ type: "traces", traceIds: ["a"] }] }), "night"],
  ];
  for (const [input, paper] of expected) assert.equal(cardPaper(input), paper);
});

test("coral says that something is wrong now: an alert or an update that is severe", () => {
  const papers = (input: Input) =>
    (["info", "low", "medium", "high", "critical"] as const).map((severity) =>
      cardPaper({ ...input, severity }),
    );
  assert.deepEqual(papers(call("change_alert")), ["teal", "teal", "coral", "coral", "coral"]);
  assert.deepEqual(papers(card()), ["night", "night", "night", "coral", "coral"]);
  assert.deepEqual(papers(card({ visual: widget() })), ["teal", "teal", "teal", "coral", "coral"]);
  // A proposal to change the agent stays what it is.
  assert.deepEqual(papers(call("edit_prompt")), Array(5).fill("indigo"));
  assert.equal(cardPictogram({ ...call("change_alert"), severity: "low" }), PICTOGRAMS.bell);
});

test("the setup is evergreen until the first run, and cream after it", () => {
  // GitHub can still wait after the first run, and a step of an edition can come before it.
  for (const step of ["github", "traces", "cloud.step"]) {
    const paper = (hasRun: boolean) => cardPaper(card({ setup: setup(step, hasRun) }));
    assert.deepEqual([paper(false), paper(true)], ["evergreen", "cream"]);
    assert.deepEqual([setupPaper("night"), setupPaper("sunrise")], [paper(false), paper(true)]);
  }
});

test("each type has a shape of its own", () => {
  const shapes = [
    call("edit_prompt"),
    call("repository_link"),
    call("change_alert"),
    call("change_dashboard"),
    call("other"),
    card(),
    card({ setup: setup("watch") }),
  ].map(cardPictogram);
  assert.equal(new Set(shapes).size, Object.keys(PICTOGRAMS).length);
  for (const rows of shapes) assert.ok(rows.every((row) => /^[.#]{5}$/.test(row)));
});

test("the place of a picture is known from the card alone", () => {
  const live = {
    label: "Failed runs",
    caption: "Live",
    display: "3",
    points: [0, 3].map((value, day) => ({ day: `2026-12-0${day + 1}`, value })),
  };
  const asFix = (over: Record<string, unknown>) =>
    card({ visual: [{ type: "fix", fixId: "f" }], fix: { ...fix, ...over } as never });
  const expected: [Input, boolean][] = [
    [asFix({ eval: tested }), true],
    [asFix({ live }), true],
    [asFix({ live: { ...live, points: null } }), false],
    [asFix({}), false],
    [card({ visual: widget("line") }), true],
    [card({ visual: widget("table") }), false],
    [card({ visual: [{ type: "traces", traceIds: ["a", "b"] }] }), true],
    [card({ visual: [{ type: "eval", evalId: "e" }] }), true],
    [call("change_alert", { alert: { name: "Slow" } }), true],
    [card({ evidence: [{ label: "Runs", value: "3" }] }), false],
    [card({ why: "It costs money." }), false],
    [card(), false],
  ];
  for (const [input, has] of expected) assert.equal(hasPicture(input), has);
});
