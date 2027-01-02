import assert from "node:assert/strict";
import { test } from "node:test";
import type { CardEvidenceData, EvidenceStep } from "@/lib/views/home/card-evidence";
import { firstRunWords } from "./first-run";

type Run = Extract<CardEvidenceData, { kind: "run" }>;

const step = (name: string, failed = false, kind: EvidenceStep["kind"] = "tool"): EvidenceStep => ({
  id: name,
  name,
  kind,
  failed,
  depth: 1,
  durationMs: 100,
  offsetRatio: 0,
  durationRatio: 0.1,
});
const said = (
  run: Partial<Run["run"]> = {},
  steps = [step("agent"), step("lookup"), step("pay")],
) => {
  const { title, text } = firstRunWords({
    kind: "run",
    run: {
      traceId: "t1",
      title: "Refund",
      startedAt: "2026-12-29T12:00:00Z",
      durationMs: 1240,
      costUsd: null,
      failed: false,
      errors: 0,
      incomplete: false,
      ...run,
    },
    steps,
    moreSteps: 0,
    slowest: null,
  });
  // The space between a number and its unit is not a plain one.
  return `${title}. ${text}`.replaceAll("\u00a0", " ");
};

test("the first run's card says what the run was, and never more", () => {
  assert.match(said(), /^Your first run took 1\.2 s\. All 2 steps succeeded\. /);
  assert.match(said({}, [step("chat")]), /It succeeded\./, "a run of one step has no count");
  assert.match(said({ errors: 1 }), /It ended well, but 1 step failed\./);
  assert.match(
    said({ failed: true, errors: 2 }, [step("agent", true), step("pay", true)]),
    /^Your first run failed after 1\.2 s\. pay returned an error\. /,
  );
  assert.match(said({ failed: true }, [step("agent", true)]), /after 1\.2 s\. I can add/);
  assert.doesNotMatch(said({ incomplete: true }), /1\.2/, "no time before the run ends");
});

test("the card never repeats what an end user searched: an API key with no content permission reads it too", () => {
  const search = step("“where is my order 4417”", true, "search");
  assert.match(
    said({ failed: true }, [step("agent", true), step("answer", true), search]),
    /^Your first run failed after 1\.2 s\. A search returned an error\. I can add/,
  );
});
