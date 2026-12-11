import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { EffectValue } from "@/components/console/fixes/FixCells";
import { FixDetail } from "@/components/console/fixes/FixDetail";
import { healthIssueIds } from "@/components/console/fixes/FixTraces";
import { IssueDetail } from "@/components/console/health/v2/IssueDetail";
import { fingerprintError } from "@/lib/readings/trace-problems/fingerprint";
import { errorHint } from "@/lib/readings/trace-problems/hints";
import { issueRows } from "@/lib/views/health/issue-rows";
import { MOCK_HEALTH_MODEL } from "@/lib/views/health/mock-fixture";
import { render } from "@/lib/views/tasks/test-support";
import { buildFixes } from "./build";
import type { CatalogTool } from "./code-free";
import { fixSavingsParts, fixSavingsText } from "./period";
import type { SessionIssueInput } from "./session-issues";
import { fixesInput } from "./test-fixtures";
import type { Fix, FixGain } from "./types";

/**
 * Proven fixes (`provenFixes`) in the Fixes Panel: the effect as one icon per measure, the issues'
 * traces in the Panel, and the change in its sentence and steps with why it holds folded. And
 * archiving one tool of an Agent health row from its Panel (`issueArchive`). Off, all as before.
 */

const PROJECT = "22222222-2222-4222-8222-222222222222";
const DAY = 86_400_000;
const SESSION_A = "sess-aaaaaaaaaaaaaaaaaaaaaaaa";
const SESSION_B = "sess-bbbbbbbbbbbbbbbbbbbbbbbb";

const attributeValues = (html: string, name: string): string[] =>
  [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((match) => match[1]!);

const GAIN: FixGain = {
  windowDays: 30,
  roundTrips: 0,
  calls: 64,
  tokens: 8_800_000,
  usd: 1.8,
  ms: 12_000,
  wasted: { calls: 64, failed: true, bytes: 0 },
};

const MESSAGE = "Description must be 10000 characters or less";
const CATALOG: readonly CatalogTool[] = [
  {
    id: "update_doc",
    name: "update_doc",
    description: "Change a document.",
    inputSchema: { type: "object", properties: { description: { type: "string" } } },
  },
];

/** An error whose own words state the change (a limit the schema can say): a proven fix. */
function tooLong(): SessionIssueInput {
  const at = Date.UTC(2026, 11, 1);
  const hint = errorHint(MESSAGE);
  return {
    id: "00000000-0000-4000-8000-000000000091",
    kind: "error_group",
    subjectKey: "update_doc|k",
    toolIds: ["update_doc"],
    severity: "medium",
    occurrences: 6,
    calls: 24,
    sessions: 12,
    toolMs: 95_000,
    argsBytes: 0,
    costUsd: 1.5,
    error: fingerprintError(MESSAGE),
    ...(hint ? { hint } : {}),
    metrics: { scopeSessions: 60, toolCalls: 400, toolFailures: 40, coveredDays: 30 },
    windowDays: 30,
    firstSeenAt: at - 9 * DAY,
    lastSeenAt: at - DAY,
    exampleSessionIds: [SESSION_A, SESSION_B],
  };
}

const sessionFix = (provenOnly: boolean): Fix => {
  const model = buildFixes(
    fixesInput({ sessionIssues: [tooLong()], provenOnly, catalog: CATALOG }),
  );
  const fix = model.open.find((item) => item.detail.source === "session");
  assert.ok(fix, "an error that states its limit gives a fix");
  return fix!;
};

test("effect: one part per measure, and the text reads as before", () => {
  const read = fixSavingsParts(GAIN, "month");
  assert.deepEqual(
    read?.parts.map((part) => [part.measure, part.value]),
    [
      ["failed", "−64"],
      ["tokens", "−8.8M"],
      ["cost", "−$1.80"],
      ["waiting", "−12 s"],
    ],
  );
  assert.equal(read?.period, "per month");
  assert.equal(
    fixSavingsText(GAIN, "month"),
    "−64 failed calls · −8.8M tokens · −$1.80 · −12 s waiting per month",
  );
  assert.equal(fixSavingsParts(null), null);
});

test("effect: with icons each measure is one icon, its figure in its tooltip and read out; off, plain text", () => {
  const on = render(createElement(EffectValue, { effect: null, gain: GAIN, icons: true }));
  assert.deepEqual(attributeValues(on, "data-effect-measure"), [
    "failed",
    "tokens",
    "cost",
    "waiting",
  ]);
  assert.match(on, /lucide-circle-x/, "a failed call is the circled x");
  assert.match(on, /lucide-clock/, "waiting is a clock");
  assert.match(on, /lucide-circle-dollar-sign/, "cost is a coin");
  // No figure is drawn: each icon carries its own, for a screen reader here and in its tooltip.
  const drawn = on.replace(/<span class="sr-only">[^<]*<\/span>/g, "");
  assert.doesNotMatch(drawn, /−64|8\.8M|\$1\.80|12 s|per month/);
  assert.match(on, /class="sr-only">−64 failed calls per month</);
  assert.match(on, /class="sr-only">−\$1\.80 per month</);
  const off = render(createElement(EffectValue, { effect: null, gain: GAIN }));
  assert.doesNotMatch(off, /data-effect-icons|lucide-circle-x/);
  assert.match(off, /−64 failed calls · −8.8M tokens/);
});

test("a session issue's sessions reach its fix only with proven fixes, each opening with the issue's calls marked", () => {
  const ref = sessionFix(true).issues[0]!;
  assert.deepEqual(
    ref.sessions?.map((session) => session.id),
    [SESSION_A, SESSION_B],
  );
  assert.match(
    ref.sessions![0]!.href,
    new RegExp(`/health/session-issues/sessions/${SESSION_A}\\?issue=error_group%3Aupdate_doc%7Ck`),
  );
  assert.equal(sessionFix(false).issues[0]?.sessions, undefined);
});

test("Fixes Panel, proven: the traces, and the change as its sentence and steps with why it holds folded", () => {
  const fix = sessionFix(true);
  const panel = (proven: boolean) =>
    render(createElement(FixDetail, { fix, actions: null, projectId: PROJECT, proven }), {
      pathname: `/project/${PROJECT}/improvement/fixes`,
    });
  const on = panel(true);
  assert.match(on, /data-fix-traces=""/);
  // The Panel reads the effect in words; only the list's rows show its icons.
  assert.doesNotMatch(on, /data-effect-icons/);
  assert.deepEqual(attributeValues(on, "data-fix-trace-session"), [SESSION_A, SESSION_B]);
  assert.match(on, /data-fix-change-lead=""/);
  // Why it holds is in a fold, closed: still in the markup, for find-in-page.
  assert.match(on, /Why this change[^]*The rule[^]*Should drop/);
  assert.doesNotMatch(on, /Already holds in your traces\./);
  const off = panel(false);
  assert.doesNotMatch(off, /data-fix-traces|data-fix-change-lead|Why this change/);
  assert.match(off, /Should drop/);
});

test("Fixes Panel: an Agent health issue's turns are read by its id; a session issue's are not", () => {
  const health = "33333333-3333-4333-8333-333333333333";
  const ids = healthIssueIds([
    { id: health, kind: "error_loop", title: "", claim: "", cost: "", figure: null, href: "" },
    {
      id: "44444444-4444-4444-8444-444444444444",
      kind: "never_works",
      title: "",
      claim: "",
      cost: "",
      figure: null,
      href: "",
      problemId: "never_works:sync_files",
    },
    {
      id: "not-a-uuid",
      kind: "error_loop",
      title: "",
      claim: "",
      cost: "",
      figure: null,
      href: "",
    },
  ]);
  assert.deepEqual(ids, [health]);
});

test("Agent health Panel: with archive, each tool of a row of several has the archive box; one archived leaves the list", () => {
  const slow = MOCK_HEALTH_MODEL.signals.find((signal) => signal.kind === "latency_outlier")!;
  const rows = issueRows({
    projectId: PROJECT,
    signals: [
      { ...slow, id: "slow-1", severity: 0.5 },
      {
        ...slow,
        id: "slow-2",
        severity: 0.4,
        subject: {
          kind: "tool",
          key: "other_tool",
          label: "other_tool",
          chips: [{ id: "other_tool", label: "other_tool", entryKind: "tool" }],
        },
      },
    ],
    tooEarly: [],
    tasks: [],
    fixes: [],
  });
  const detail = (archiveMember: { gone: ReadonlySet<string> } | null, tracesFirst = false) =>
    render(
      createElement(IssueDetail, {
        projectId: PROJECT,
        row: rows[0]!,
        initialMemberId: "slow-1",
        examplesAllowed: true,
        upgradeHref: null,
        focusExamples: false,
        cache: new Map(),
        archiveMember: archiveMember ? { ...archiveMember, onArchive: () => {} } : null,
        tracesFirst,
      }),
    );
  assert.deepEqual(attributeValues(detail({ gone: new Set() }), "data-member-archive"), [
    "slow-1",
    "slow-2",
  ]);
  // One archived here: the Tools list keeps the one left, with its own archive box, and no "All".
  const one = detail({ gone: new Set(["slow-2"]) });
  assert.deepEqual(attributeValues(one, "data-member-archive"), ["slow-1"]);
  assert.doesNotMatch(one, /other_tool/);
  assert.doesNotMatch(one, /All 1 /);
  assert.deepEqual(attributeValues(detail(null), "data-member-archive"), []);

  // The grouped list: the traces right under what to do, before the tools and why it matters.
  const first = detail(null, true);
  assert.match(
    first,
    /data-issue-traces="first"[^]*>Traces<\/h3>[^]*>Tools<\/h3>[^]*Why it matters/,
  );
  const today = detail(null);
  assert.doesNotMatch(today, /data-issue-traces/);
  assert.match(today, /Why it matters[^]*Example turns/);
});
