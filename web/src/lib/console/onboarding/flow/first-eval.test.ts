import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_EVAL_NAME_CHARS } from "@/lib/views/evals/domain/eval";
import type { FormContext } from "@/lib/views/evals/eval-form";
import { type LibraryEntry, listScorerLibrary } from "@/lib/views/evals/scorer-library";
import { firstEvalBody, firstEvalSetup } from "./first-eval";

const entry = (over: Partial<LibraryEntry>): LibraryEntry => ({
  source: "project",
  id: "s1",
  name: "Answers the request",
  description: null,
  kind: "judge" as LibraryEntry["kind"],
  usable: true,
  why: null,
  settings: [],
  evalName: null,
  ...over,
});
const SANDBOX = {
  name: "support-bot",
  versions: [{ id: crypto.randomUUID(), label: "abc", params: [] }],
};

test("without a ready sandbox the eval waits for one", () => {
  assert.deepEqual(firstEvalSetup({ sandboxes: [], library: [entry({})] }), { kind: "no_sandbox" });
});

test("only the scorers a trial can run with no settings, the project's own first", () => {
  const setup = firstEvalSetup({
    sandboxes: [SANDBOX],
    library: [
      entry({
        source: "predefined",
        id: "exact",
        name: "Exact match",
        settings: [{ name: "expected", type: "string", description: "x" }],
      }),
      entry({ source: "predefined", id: "no_error", name: "Runs without errors" }),
      entry({ source: "project", id: "p1", name: "Answers the request" }),
      entry({ source: "project", id: "p2", name: "Broken", usable: false, why: "gone" }),
    ],
  });
  assert.equal(setup.kind, "ready");
  if (setup.kind !== "ready") return;
  assert.deepEqual(setup.sandboxes, ["support-bot"]);
  assert.deepEqual(
    setup.scorers.map(({ name }) => name),
    ["Answers the request", "Runs without errors"],
  );
});

test("the exact scorer is not offered: a row from a trace has no expected answer", async () => {
  const library = await listScorerLibrary("p", {
    library: { projectScorers: async () => [] },
    evals: { list: async () => [] },
  });
  assert.ok(library.some(({ id }) => id === "output_equals_expected"));
  const setup = firstEvalSetup({ sandboxes: [SANDBOX], library });
  assert.ok(setup.kind === "ready" && setup.scorers.length > 0);
  assert.ok(!setup.scorers.some(({ key }) => key === "predefined:output_equals_expected"));
});

test("a sandbox but no scorer a trial can run: the step says so", () => {
  assert.deepEqual(
    firstEvalSetup({ sandboxes: [SANDBOX], library: [entry({ usable: false, why: "gone" })] }),
    { kind: "no_scorer" },
  );
});

test("the body runs the newest version on the last traces, one trial, the scorer deciding", () => {
  const ctx: FormContext = { sandboxes: [SANDBOX], library: [entry({ id: "p1" })] };
  const made = firstEvalBody(ctx, { sandbox: "support-bot", scorer: "project:p1", traces: "20" });
  assert.ok(made.ok);
  if (!made.ok) return;
  assert.equal(made.body.name, "First eval of support-bot");
  assert.equal(made.body.sandboxName, "support-bot");
  assert.equal(made.body.sandboxVersionId, null, "the newest ready version");
  assert.deepEqual(made.body.dataset, { query: { kind: "last_traces", limit: 20 } });
  assert.equal(made.body.trials, 1);
  assert.equal(made.body.scorers.length, 1);
  assert.equal(made.body.scorers[0]?.gating, true);
});

test("a bad number of traces is refused with the console's own message", () => {
  const ctx: FormContext = { sandboxes: [SANDBOX], library: [entry({ id: "p1" })] };
  const made = firstEvalBody(ctx, { sandbox: "support-bot", scorer: "project:p1", traces: "0" });
  assert.equal(made.ok, false);
  if (made.ok) return;
  assert.match(made.message, /number of traces/);
});

test("a long sandbox name still makes an eval name within the limit", () => {
  const long = "s".repeat(128);
  const ctx: FormContext = {
    sandboxes: [{ ...SANDBOX, name: long }],
    library: [entry({ id: "p1" })],
  };
  const made = firstEvalBody(ctx, { sandbox: long, scorer: "project:p1", traces: "20" });
  assert.ok(made.ok, made.ok ? "" : made.message);
  if (!made.ok) return;
  assert.ok(made.body.name.length <= MAX_EVAL_NAME_CHARS);
  assert.ok(made.body.name.startsWith("First eval of sss"));
});
