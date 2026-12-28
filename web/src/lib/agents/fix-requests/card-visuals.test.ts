import assert from "node:assert/strict";
import { test } from "node:test";
import type { Fix } from "@/lib/views/fixes/types";
import type { FailedRun } from "@/lib/views/prompt-edits/domain/active";
import { type CardVisualDeps, fixCardVisuals } from "./card-visuals";
import type { FixStageView } from "./view";

const NOW = new Date("2026-12-16T12:00:00Z");

const promptFix = {
  id: "prompt:p1",
  source: "prompt",
  aliases: ["prompt-old:p1"],
  kindLabel: "Prompt edit",
  subject: { tools: [], tasks: [], topics: [] },
  issues: [],
  detail: { source: "prompt", pattern: "refund amount <n> missing", promptName: "support" },
} as unknown as Fix;

const craftFix = {
  id: "craft:c1",
  source: "craft",
  title: "Merge lookup_order and get_order",
  why: "Called together in 9 of 10 runs.",
  actions: { copy: { label: "Copy prompt", text: "Merge the two tools." } },
  aliases: [],
  kindLabel: "Merge tools",
  subject: { tools: [], tasks: [{ label: "Orders" }], topics: [] },
  issues: [],
  detail: { source: "craft" },
} as unknown as Fix;

const run = (
  at: string,
  error: string,
  prompt: FailedRun["prompts"][number] | null = null,
): FailedRun => ({
  traceId: at,
  at: new Date(at),
  agentKey: null,
  prompts: prompt ? [prompt] : [],
  matched: [],
  error,
});

function deps(over: Partial<CardVisualDeps> = {}): CardVisualDeps & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    enabled: async () => true,
    fixes: async () => {
      reads.push("fixes");
      return [promptFix, craftFix];
    },
    stages: async () => {
      reads.push("stages");
      return {
        "prompt:p1": { stage: "ready", attention: [], test: null } as unknown as FixStageView,
      };
    },
    badges: async () => ({}),
    failedRuns: async () => {
      reads.push("runs");
      return [
        run("2026-12-16T01:00:00Z", "Refund amount 42 missing", {
          name: "support",
          version: 3,
          source: "platform",
        }),
        run("2026-12-15T01:00:00Z", "refund amount 7 missing"),
        // Another prompt, the same pattern: not the fix's.
        run("2026-12-15T02:00:00Z", "refund amount 9 missing", {
          name: "billing",
          version: 1,
          source: "platform",
        }),
        run("2026-12-15T03:00:00Z", "timeout"),
      ];
    },
    now: () => NOW,
    onError: () => {},
    ...over,
  };
}

const card = (fixId: string | null) => ({
  visual: fixId ? [{ type: "fix", fixId }] : [{ type: "traces" }],
});

test("cards with no fix link read nothing", async () => {
  const d = deps();
  const out = await fixCardVisuals("p", [card(null)], d);
  assert.equal(out.size, 0);
  assert.deepEqual(d.reads, []);
});

test("the switch off reads no fix", async () => {
  const d = deps({ enabled: async () => false });
  assert.equal((await fixCardVisuals("p", [card("prompt:p1")], d)).size, 0);
  assert.deepEqual(d.reads, []);
});

test("a prompt edit's card counts its failures on its prompt and pattern, by the id the card names", async () => {
  const out = await fixCardVisuals("p", [card("prompt-old:p1")], deps());
  const visual = out.get("prompt-old:p1");
  assert.ok(visual);
  assert.equal(visual.stage.label, "Ready to apply");
  assert.equal(visual.live?.display, "2");
  assert.equal(visual.live?.points?.length, 7);
});

test("a fix with no live series reads no failed run and draws no trend", async () => {
  const d = deps();
  const out = await fixCardVisuals("p", [card("craft:c1")], d);
  assert.equal(out.get("craft:c1")?.live, null);
  assert.equal(out.get("craft:c1")?.task, "Orders");
  assert.equal(d.reads.includes("runs"), false);
});

test("a fix that Ratel does not apply hands its prompt to the coding agent; a prompt edit does not", async () => {
  const out = await fixCardVisuals("p", [card("craft:c1"), card("prompt:p1")], deps());
  assert.deepEqual(out.get("craft:c1")?.handoff, {
    label: "Copy prompt",
    text: "Merge the two tools.",
  });
  assert.equal(out.get("prompt:p1")?.handoff, null);
});

test("a linked fix that is no longer open has no face", async () => {
  assert.equal((await fixCardVisuals("p", [card("issue:gone")], deps())).size, 0);
});

test("a failed read costs the faces and is reported, never the cards", async () => {
  const errors: unknown[] = [];
  const out = await fixCardVisuals(
    "p",
    [card("prompt:p1")],
    deps({
      stages: async () => {
        throw new Error("boom");
      },
      onError: (err) => errors.push(err),
    }),
  );
  assert.equal(out.size, 0);
  assert.equal(errors.length, 1);
});

test("a failed read of the runs costs the trend only: the stage and the eval stay", async () => {
  const errors: unknown[] = [];
  const out = await fixCardVisuals(
    "p",
    [card("prompt:p1")],
    deps({
      failedRuns: async () => {
        throw new Error("clickhouse down");
      },
      onError: (err) => errors.push(err),
    }),
  );
  const visual = out.get("prompt:p1");
  assert.equal(visual?.stage.label, "Ready to apply");
  assert.equal(visual?.live, null);
  assert.equal(errors.length, 1);
});
