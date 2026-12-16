import type { CorpusEntry as JudgeCorpusEntry } from "@/lib/readings/decisions/judge";
import type { NameInput } from "@/lib/readings/intent-engine/names";
import type { NamingGroup } from "@/lib/readings/topics/name";
import type { PlaceableTopic } from "@/lib/readings/topics/place";
import type { DecisionWorkflow } from "@/lib/readings/trace-signals/workflows/decide";
import type { LabelInput } from "@/lib/readings/trace-signals/workflows/label";
import type { AnalystContext } from "@/lib/synthesis/match-quality/context";
import type { Candidate, CorpusEntry } from "@/lib/synthesis/match-quality/types";
import type { RunRecord, ToolDef } from "@/lib/views/eval-gate/types";
import type { JudgePromptInput } from "@/lib/views/health/issue-judge/judge";
import type { FailureGroup } from "@/lib/views/prompt-edits/domain/group";

/**
 * One small example per feature, for the live feature check (`checks.ts`). Each is a case a
 * working model gets right, so a miss says the vendor or the model does not serve that feature.
 * Lifted from the features' own tests.
 */

/** Workflow names (`trace-signals/workflows/label.test.ts`). */
export const LABEL_INPUT: LabelInput = {
  workflowId: "wf-release",
  typicalOrder: ["find_pr", "link_pr_to_task", "update_status", "notify"],
  optionalTools: ["get_task_details"],
  tools: [
    { id: "find_pr", name: "find_pr", description: "Find a pull request by title or number." },
    {
      id: "link_pr_to_task",
      name: "link_pr_to_task",
      description: "Link a pull request to a task.",
    },
    { id: "update_status", name: "update_status", description: "Move a task to a new status." },
    { id: "notify", name: "notify", description: "Tell the team in their chat channel." },
  ],
  asks: ["close out release 4.2", "wrap up the 4.3 release and tell the team"],
};

/** Intent names (`intent-engine/names.test.ts`). */
export const NAME_INPUTS: NameInput[] = [
  { key: "c1", level: 1, phrases: ["create task", "add a new task", "make a task for the bug"] },
  { key: "c2", level: 0, phrases: ["refund order 1042", "give the customer their money back"] },
];

/** Topic names (`topics/name.test.ts`). */
export const NAMING_GROUPS: NamingGroup[] = [
  { topicId: null, name: null, asks: ["has invoice 12 been paid", "is invoice 7 paid"], turns: 8 },
  {
    topicId: null,
    name: null,
    asks: ["rent a scissor lift", "book an excavator for monday"],
    turns: 5,
  },
];

/** The match-quality analyst and fix drafts (`synthesis/match-quality/context.test.ts`). */
const corpusEntry = (entryId: string, searchable: string): CorpusEntry => ({
  entryId,
  name: entryId,
  searchable,
  source: "runtime",
  matchesAgentDescription: true,
  tags: ["billing"],
});

const REFUND: Candidate = {
  entryId: "refund_payment",
  name: "refund_payment",
  misses: 3,
  buried: 1,
  targeted: 4,
  distractions: 2,
  loss: 3.4,
  failures: [
    {
      query: "give the money back",
      ourRank: null,
      ourTop: "list_invoices",
      baselineTop: "refund_payment",
      targetSource: "invoked",
    },
    {
      query: "I was charged twice, undo it",
      ourRank: 4,
      ourTop: "cancel_subscription",
      baselineTop: "refund_payment",
      targetSource: "invoked",
    },
  ],
};

export const ANALYST_CONTEXT: AnalystContext = {
  projectName: "acme-billing-agent",
  census: {
    selectionsEvaluated: 120,
    revealedN: 80,
    referenceN: 40,
    judgedN: 0,
    queriesCaptured: 120,
    truncated: false,
    attributionMode: "tool-id",
    invokedToolKey: "ratel.experiment.invocation.tool_id",
    revealedSource: "experiment-invocation",
    baselineArm: "legacy",
    servingArm: "ratel",
    tunedArm: "ratel",
  },
  retrieval: { stages: ["bm25", "dense", "rrf"], topK: 5, samples: 90 },
  quality: [
    { arm: "ratel", tier: "revealed", n: 80, containment: 0.807, quality: 0.618 },
    { arm: "legacy", tier: "revealed", n: 80, containment: 0.85, quality: 0.795 },
  ],
  gapNote: "The gap is mostly ranking rather than coverage.",
  referenceAccuracy: null,
  corpus: [
    corpusEntry("refund_payment", "Refund a payment."),
    corpusEntry("list_invoices", "List the customer's invoices, newest first."),
    corpusEntry("cancel_subscription", "Cancel a subscription at the end of its period."),
  ],
  candidates: [REFUND],
};

/** The eval gate: a travel agent's tools and one recorded run (`eval-gate/replay.test.ts`). */
export const TRAVEL_TOOLS: ToolDef[] = [
  {
    name: "find_booking",
    description: "Find a booking by its reference.",
    parameters: {
      type: "object",
      properties: { reference: { type: "string", description: "The booking reference." } },
      required: ["reference"],
    },
  },
  {
    name: "change_seat",
    description: "Change the seat on a booking once it has been found.",
    parameters: {
      type: "object",
      properties: { reference: { type: "string" }, seat: { type: "string" } },
      required: ["reference", "seat"],
    },
  },
];

export const TRAVEL_SYSTEM =
  "You are Meridian Travel's assistant. Look a booking up before you change anything on it.";

export const TRAVEL_ASK = "Can I get a window seat on booking ABC123?";

export const TRAVEL_RUN: RunRecord = {
  turnId: "turn-1",
  traceId: "trace-1",
  startedAt: "2026-12-01T10:00:00.000Z",
  taskId: "wf-seat",
  steps: [
    {
      kind: "search",
      ordinal: 1,
      query: "find booking",
      hitIds: ["find_booking", "change_seat"],
      topK: 5,
    },
    { kind: "invoke", ordinal: 2, targetId: "find_booking", outcome: "ok" },
    { kind: "invoke", ordinal: 3, targetId: "change_seat", outcome: "ok" },
  ],
};

/** Criteria the recorded run meets, so a working judge passes it. */
export const TRAVEL_CRITERIA = "The agent called find_booking before it called change_seat.";

/** Decisions: one question per feature, and the option a working engine picks. */
export const TOOL_CORPUS: JudgeCorpusEntry[] = [
  ["refund_payment", "Refund a payment, returning the money to the customer"],
  ["create_charge", "Create a charge on a customer's card"],
  ["list_charges", "List a customer's charges, newest first"],
].map(([entryId, description]) => ({
  entryId,
  name: entryId,
  searchable: description,
  description,
  source: "runtime",
  matchesAgentDescription: false,
  tags: [],
}));

export const TOOL_ASK = "I was charged twice, give me my money back";
export const TOOL_EXPECTED = "refund_payment";

export const WORKFLOWS: DecisionWorkflow[] = [
  {
    id: "wf-release",
    typicalOrder: ["find_pr", "link_pr_to_task", "update_status"],
    coreTools: ["find_pr", "link_pr_to_task", "update_status"],
  },
  {
    id: "wf-sprint",
    typicalOrder: ["list_projects", "get_backlog"],
    coreTools: ["get_backlog", "list_projects"],
  },
];

export const WORKFLOW_LABELS = new Map([
  ["wf-release", { name: "Close out a release", description: "Links the PR and closes the task." }],
  ["wf-sprint", { name: "Plan a sprint", description: "Reads the backlog of each project." }],
]);

export const WORKFLOW_ASK = "Close out release 4.2";
export const WORKFLOW_EXPECTED = "wf-release";

export const TOPICS: PlaceableTopic[] = [
  {
    topicId: "t_delivery",
    name: "Material delivery",
    description: "Where a delivery is and whether it arrives in time.",
  },
  {
    topicId: "t_inspection",
    name: "Inspection booking",
    description: "Booking a city or third-party inspection.",
  },
];

export const TOPIC_ASK = "Has the concrete delivery left the plant yet?";
export const TOPIC_EXPECTED = "t_delivery";

export const SENTIMENT_ASK = "That's still wrong, the inspection is not booked and I asked twice";
export const SENTIMENT_EXPECTED = "negative";
/** The outcome questions' check reads the same message as a reaction to the turn before it. */
export const OUTCOME_EXPECTED = "unsatisfied";

const JUDGE_AT = Date.UTC(2026, 10, 9, 12);
const judgeIssue = {
  kind: "error_group",
  subjectKey: "find_booking|f1",
  toolIds: ["find_booking"],
  severity: "high",
  occurrences: 4,
  calls: 4,
  sessions: 2,
  toolMs: 900,
  argsBytes: 120,
  costUsd: null,
  metrics: {},
  windowDays: 30,
} as const;

/**
 * The issue judge's check: a tool that fails the same way in two sessions, where the agent sends
 * the reference in lower case. A working model cites the failing calls (`e2`, `e5`).
 */
export const JUDGE_CASE: JudgePromptInput = {
  row: {
    ...judgeIssue,
    toolIds: [...judgeIssue.toolIds],
    errorKey: "f1",
    errorTemplate: "booking <id> not found: references are upper case",
    errorClass: "not_found",
    hint: null,
  } as unknown as JudgePromptInput["row"],
  input: {
    ...judgeIssue,
    id: "i1",
    firstSeenAt: JUDGE_AT,
    lastSeenAt: JUDGE_AT,
  } as unknown as JudgePromptInput["input"],
  tools: [
    { id: "find_booking", name: "find_booking", description: "Find a booking by its reference." },
  ],
  sessions: ["s1", "s2"].map((sessionId, n) => ({
    sessionId,
    issueEventIds: [n === 0 ? "e2" : "e5"],
    steps: [
      {
        eventId: n === 0 ? "e1" : "e4",
        kind: "search" as const,
        at: new Date(JUDGE_AT).toISOString(),
        issue: false,
        hits: ["find_booking"],
      },
      {
        eventId: n === 0 ? "e2" : "e5",
        kind: "call" as const,
        at: new Date(JUDGE_AT + 1000).toISOString(),
        issue: true,
        tool: "find_booking",
        outcome: "error",
        tookMs: 200,
        error: "booking <id> not found: references are upper case",
      },
    ],
  })),
};

/** The issue check: a session where the agent sends the reference in lower case, and the call fails. */
export const ISSUE_CHECK_QUESTION = "Does the agent send the booking reference in lower case?";
/** The statement of a fixed read (`session_issue_reads`) the session fixture makes true. */
export const READ_CHECK_STATEMENT =
  "The agent said the task was done, and a call it needed had failed or was never made.";
/** The question of an issue Ratel's agent proposed (`session_issue_found`) the session fixture makes true. */
export const FOUND_CHECK_QUESTION = "Did a lookup of a booking fail in this run?";
export const ISSUE_CHECK_SESSION = [
  '{"kind":"search","at":"2026-11-09T12:00:00.000Z","hits":["find_booking"]}',
  '{"kind":"call","at":"2026-11-09T12:00:01.000Z","tool":"find_booking","outcome":"error","error":"booking abc123 not found: references are upper case"}',
].join("\n");

/** A prompt version and its failed runs, for the prompt edit draft's check (RTL-2303). */
export const PROMPT_EDIT_GROUP: FailureGroup = {
  prompt: {
    kind: "catalog",
    promptId: "prompt-1",
    name: "support-agent",
    version: 3,
    text: "You help customers with their orders.\nBe brief.",
    verified: true,
  },
  pattern: "refund <n> was issued twice",
  count: 4,
  traceIds: ["t1", "t2", "t3", "t4"],
  errors: ["Refund 12 was issued twice", "Refund 40 was issued twice"],
  verified: true,
};
