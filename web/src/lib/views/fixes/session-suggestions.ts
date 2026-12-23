import type { ErrorHint } from "@/lib/readings/trace-problems/hints";
import { fixProof } from "@/lib/readings/trace-problems/proof";
import type { ProblemMetric } from "@/lib/readings/trace-problems/types";
import { listOf, plural } from "./copy";
import type { FixKind } from "./kinds";
import type { SessionIssueInput } from "./session-issues";

/**
 * What to change for a session issue, written by rules: one sentence that
 * names the tool (and the argument, limit, tool or account when the error's
 * own words gave one), up to three steps, the rule behind it that holds for
 * the customer's other tools, and the number that should drop once it is made.
 *
 * A specific is said only when it was read exactly (`lib/trace-problems/hints.ts`);
 * without one the general change of the kind is said. No model writes this, so
 * every issue has a suggestion with or without one. Pure.
 */

export interface SessionSuggestion {
  /** What to change, in one sentence. */
  what: string;
  /** How, in up to three steps. */
  steps: string[];
  /** The rule behind it, for the other tools. */
  rule: string;
  /** The number that should drop, with what it is today. */
  watch: string;
  /**
   * Where it came from: specifics read in the error's own words, the kind of
   * issue alone, or the kind of fix a stored hint carries for an error the
   * rules could not classify (`ErrorHint.decided`; nothing in this edition
   * writes one), or the cause found by comparing the runs with the issue
   * against the runs without it (`cause-fixes.ts`).
   */
  basis: "message" | "kind" | "model" | "cause";
  /**
   * How large the change is, when it is a small one: a description, a schema
   * constraint, a parameter, an error text, a line of instructions. Absent for
   * a change that is not small (a new or faster tool, a batch call): that is
   * something to plan, not a fix to make and measure.
   */
  size?: FixSize;
  /** How to take the change back, in one sentence; set with `size`. */
  undo?: string;
  /**
   * Where the fixed state already works in the project's own traces
   * (`lib/trace-problems/proof.ts`); absent when nothing shows it, and then
   * the suggestion is something to investigate, not a fix to make.
   */
  proof?: string;
  /** What could also help and no trace can show: said apart, never as a step of the fix. */
  unproven?: string[];
}

export const FIX_SIZES = [
  "description",
  "schema",
  "parameter",
  "error_text",
  "instruction",
  "account",
] as const;
export type FixSize = (typeof FIX_SIZES)[number];

export const FIX_SIZE_LABELS: Readonly<Record<FixSize, string>> = {
  description: "A description",
  schema: "A schema constraint",
  parameter: "A parameter or a name",
  error_text: "An error message",
  instruction: "A line of instructions",
  account: "A connected account",
};

/** The kinds of fix that are one small change, with how to take it back. The rest reshape a tool or its service. */
const SMALL_CHANGE: Readonly<Partial<Record<FixKind, { size: FixSize; undo: string }>>> = {
  schema: {
    size: "schema",
    undo: "Remove the constraint or the parameter description you added; calls that worked before still work.",
  },
  prerequisite: {
    size: "instruction",
    undo: "Remove the line you added to the tool's description or the agent's instructions.",
  },
  "fail-clearly": {
    size: "error_text",
    undo: "Put the old error text back; keep the code field as it was.",
  },
  "tell-apart": { size: "description", undo: "Put the old descriptions back." },
  rewrite: { size: "description", undo: "Put the old description back." },
  rename: { size: "parameter", undo: "Remove the alias; the tool keeps its own name." },
  limit: { size: "parameter", undo: "Set the limit back to its value before." },
};

/** Whether a fix kind is one small change that can be taken back. */
export const isSmallChange = (kind: FixKind): boolean => SMALL_CHANGE[kind] !== undefined;

export const MAX_SUGGESTION_STEPS = 3;

export interface SuggestionContext {
  /** A tool's display name. */
  name: (id: string) => string;
  /** The display name of a tool the catalog has, by id or name; null when it has none: a tool an error names is said only when it exists. */
  knownTool?: (idOrName: string) => string | null;
  /**
   * Whether a tool is the project's own (in its catalog); null when the
   * project sent no catalog. A change to a tool that may come with the
   * harness is also said as a change to the agent's instructions.
   */
  owns?: (toolId: string) => boolean | null;
}

const num = (value: ProblemMetric | undefined): number => (typeof value === "number" ? value : 0);
const count = (n: number): string => Math.round(n).toLocaleString("en-US");

function duration(ms: number): string {
  if (ms < 1_000) return `${count(ms)} ms`;
  if (ms < 60_000) return `${(Math.round(ms / 100) / 10).toLocaleString("en-US")} s`;
  if (ms < 3_600_000) return `${(Math.round(ms / 6_000) / 10).toLocaleString("en-US")} min`;
  return `${(Math.round(ms / 360_000) / 10).toLocaleString("en-US")} h`;
}

function size(bytes: number): string {
  if (bytes >= 1_000_000) return `${(Math.round(bytes / 100_000) / 10).toLocaleString("en-US")} MB`;
  return `${count(bytes / 1_000)} KB`;
}

const percent = (share: number): string => {
  const value = share * 100;
  return value > 0 && value < 1
    ? `${(Math.round(value * 10) / 10).toLocaleString("en-US")}%`
    : `${Math.round(value)}%`;
};
const dayOf = (at: number): string =>
  new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

const UNIT_ONE: Readonly<Record<NonNullable<ErrorHint["limit"]>["unit"], string>> = {
  characters: "character",
  items: "item",
  bytes: "byte",
  tokens: "token",
};

/** "10,000-character", for "the 10,000-character limit". */
export function limitWords(limit: NonNullable<ErrorHint["limit"]>): string {
  return `${count(limit.value)}-${UNIT_ONE[limit.unit]}`;
}

/** The schema keyword a limit is declared with, when JSON Schema has one for its unit. */
function schemaKeyword(limit: NonNullable<ErrorHint["limit"]>): string | null {
  return limit.unit === "characters"
    ? `maxLength: ${limit.value}`
    : limit.unit === "items"
      ? `maxItems: ${limit.value}`
      : null;
}

type Issue = Pick<
  SessionIssueInput,
  | "kind"
  | "toolIds"
  | "calls"
  | "sessions"
  | "occurrences"
  | "toolMs"
  | "argsBytes"
  | "metrics"
  | "error"
  | "hint"
  | "windowDays"
>;

/** The days the issue's figures cover: the days its events span, at most the window read. */
const coveredDays = (
  issue: Pick<SessionIssueInput, "windowDays"> & Partial<Pick<SessionIssueInput, "metrics">>,
): number => {
  const covered = issue.metrics?.coveredDays;
  return typeof covered === "number" && covered > 0
    ? Math.min(covered, issue.windowDays)
    : issue.windowDays;
};
const over = (
  issue: Pick<SessionIssueInput, "windowDays"> & Partial<Pick<SessionIssueInput, "metrics">>,
): string => `over the last ${plural(coveredDays(issue), "day", "days")}`;
const inSessions = (issue: Pick<SessionIssueInput, "sessions">): string =>
  `in ${plural(issue.sessions, "session", "sessions")}`;

function failuresWatch(issue: Issue, tool: string, of: string): string {
  return `Failed calls of ${tool} with this ${of}: ${count(issue.calls)} ${inSessions(issue)} ${over(issue)}.`;
}

function errorSuggestion(
  issue: Issue,
  kind: FixKind,
  tool: string,
  ctx: SuggestionContext,
): SessionSuggestion {
  const error = issue.error!;
  const hint = issue.hint ?? {};
  if (error.noDetail) {
    const code =
      error.template && error.template !== "No message"
        ? `only the code ${error.template}`
        : "no message";
    const fast = num(issue.metrics.fastRejected);
    const again = num(issue.metrics.failedAgain);
    return {
      what: `Make ${tool} say why it failed: today it returns ${code}.`,
      steps: [
        `In ${tool}'s error, name the argument that was wrong and the rule it broke.`,
        fast * 2 >= issue.calls && fast > 0
          ? `Start with its argument checks: ${count(fast)} of ${count(issue.calls)} failures came back at once, before the tool did any work.`
          : "Add what the agent should send or do instead.",
        "Keep the code as a field beside the message, so nothing that reads it breaks.",
      ],
      rule: "An error should say what was wrong and what to send instead. A bare code gives the agent nothing to correct, so it guesses or gives up.",
      watch:
        again > 0
          ? `Failures of ${tool} the agent repeated without a fix: ${count(again)} of ${count(issue.calls)} ${over(issue)}.`
          : failuresWatch(issue, tool, "code"),
      basis: "kind",
    };
  }
  // An error the rules could not classify, with the fix a decision model picked: said as that kind of error.
  const decided = error.errorClass === "other" ? hint.decided?.fix : undefined;
  const decidedClass = decided
    ? (
        {
          schema: "validation",
          prerequisite: "not_found",
          "tell-apart": "wrong_tool",
          connect: "not_connected",
        } as const
      )[decided]
    : null;
  if (decidedClass)
    return {
      ...errorSuggestion(
        {
          ...issue,
          error: { ...error, errorClass: decidedClass },
          hint: { ...hint, decided: undefined },
        },
        kind,
        tool,
        ctx,
      ),
      basis: "model",
    };
  switch (error.errorClass) {
    case "limit": {
      const { limit, argument } = hint;
      const keyword = limit ? schemaKeyword(limit) : null;
      const where = argument ? `on ${argument}` : "on the argument it applies to";
      return {
        what: limit
          ? `State the ${limitWords(limit)} limit${argument ? ` on ${argument}` : ""} in ${tool}'s input schema.`
          : `State ${argument ? `the limit on ${argument}` : "the limit this error names"} in ${tool}'s input schema.`,
        steps: [
          keyword
            ? `Set ${keyword} ${where} in the schema.`
            : `Write the limit${limit ? ` of ${count(limit.value)} ${limit.unit}` : ""} into the description ${argument ? `of ${argument}` : "of the argument it applies to"}.`,
          `Say in ${tool}'s description what to do with more: shorten it, or split it over several calls.`,
          "Keep the error as it is: it already states the limit.",
        ],
        rule: "A limit belongs in the schema. The agent then stays under it on the first call instead of finding it by failing.",
        watch: failuresWatch(issue, tool, "error"),
        basis: limit || argument ? "message" : "kind",
      };
    }
    case "not_found":
      return {
        what: `Have the agent look the id up before it calls ${tool}.`,
        steps: [
          `Say in ${tool}'s description which tool returns the ids it accepts.`,
          "When an id is not found, return the closest matches or the tool that lists them.",
          "Accept a name as well as an id where you can.",
        ],
        rule: "A tool that takes an id should say where the id comes from. An agent that has to guess an id will guess wrong.",
        watch: failuresWatch(issue, tool, "error"),
        basis: "kind",
      };
    case "rate_limit":
      return {
        what: `Offer a batch version of ${tool}, so one call replaces the run that gets throttled.`,
        steps: [
          `Add an argument to ${tool} that takes several items at once.`,
          "Return how long to wait with the rate-limit error, so the agent waits instead of calling again.",
        ],
        rule: "When an agent calls one tool many times in a row, give it one call that does the same. Throttling it only adds failed calls.",
        watch: failuresWatch(issue, tool, "error"),
        basis: "kind",
      };
    case "wrong_tool": {
      const named = hint.tool ?? error.suggestedTool ?? null;
      const other = named ? (ctx.knownTool ? ctx.knownTool(named) : named) : null;
      return {
        what: other
          ? `Say in ${tool}'s description when to use ${other} instead.`
          : `Say in ${tool}'s description which tool to use instead.`,
        steps: [
          `Add one sentence to ${tool}'s description: the case this error describes, and that ${other ?? "the other tool"} handles it.`,
          `Add the matching sentence to ${other ? `${other}'s` : "the other tool's"} description, so a search for that case finds it first.`,
          `Or have ${tool} handle the case itself and return the result.`,
        ],
        rule: "If an error sends the agent to another tool, the descriptions should have sent it there first. A description should also say what its tool is not for.",
        watch: failuresWatch(issue, tool, "error"),
        basis: other ? "message" : "kind",
      };
    }
    case "not_connected": {
      const account = hint.account ?? null;
      return {
        what: account
          ? `Connect ${account} for the people who use this agent: ${tool} cannot run without it.`
          : `Connect the account ${tool} needs.`,
        steps: [
          `Connect ${account ?? "the account the error names"} where your agent's connections are set up.`,
          `Say in ${tool}'s description that it needs a connected ${account ? `${account} account` : "account"}, so the agent asks the user before it calls.`,
          "Have the error say who has to connect and where, so the agent can pass that on.",
        ],
        rule: "A tool that needs a login should say so in its description, and its error should say who can fix it. The agent cannot connect an account by itself.",
        watch: failuresWatch(issue, tool, "error"),
        basis: account ? "message" : "kind",
      };
    }
    default: {
      // Rejected arguments, and any class a caller maps to a schema change.
      const { argument } = hint;
      return {
        what: argument
          ? `State the rule for ${argument} in ${tool}'s input schema.`
          : `Put the rule this error states into ${tool}'s input schema.`,
        steps: [
          argument
            ? `Add the rule the error states to ${argument}'s description in the schema: its format, or the values it accepts.`
            : "Find the argument the error is about and add the rule to its description in the schema.",
          hint.valuesPerProject === true
            ? "The accepted values depend on the project or workspace: name the tool that lists them in the argument's description."
            : hint.valuesPerProject === false
              ? "The accepted values are fixed: declare them as an enum, so the agent cannot send anything else."
              : "If the accepted values are fixed, declare them as an enum. If they depend on the project or workspace, name the tool that lists them.",
          "Keep the error as it is: it already says what was wrong.",
        ],
        rule: "A rule the agent learns only from an error costs a failed call every time. Put it in the schema, where the agent reads it before the call.",
        watch: failuresWatch(issue, tool, "error"),
        basis: argument ? "message" : "kind",
      };
    }
  }
}

const str = (value: ProblemMetric | undefined): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;
const has = (value: ProblemMetric | undefined): value is number => typeof value === "number";
/** A share read in the traces is a finding from this share on. */
const MOSTLY = 0.5;

/** What to send when the traces can't say why a tool failed. */
const SEND_REASON =
  "Send a class with each failed call (the span's `error.type`: validation, not_found, denied, timeout…), so the next reading can name the cause. The message itself is not needed.";

/**
 * A detour after a failure: the change follows from what the traces say about
 * the call that then worked. The same arguments worked: the call needed a step
 * first. Other arguments worked: the detour told the agent what to send. The
 * detour's tool is on the failing tool's own server: the step is part of its API.
 */
function recoverySuggestion(
  issue: Issue,
  tool: string,
  detour: readonly string[],
  owned: boolean | null,
): SessionSuggestion {
  const m = issue.metrics;
  const named = listOf(detour);
  const siblings = (str(m.siblings) ?? "").split(", ").filter(Boolean);
  // The step to do first: the tool's own server's step when there is one, else the detour.
  const step = siblings[0] ?? named;
  // Steps the agent ran before the step itself each time: looking it up, when it is loaded on demand.
  const lookups =
    siblings.length > 0
      ? detour.slice(0, detour.indexOf(siblings[0]!)).filter((one) => !siblings.includes(one))
      : [];
  const proven =
    has(m.stepFirstCalls) &&
    m.stepFirstCalls > 0 &&
    num(m.stepFirstRate) <= num(m.withoutStepRate) / 2;
  const finding = proven
    ? `When ${step} had already run in the session, ${tool} failed ${percent(num(m.stepFirstRate))} of ${count(num(m.stepFirstCalls))} calls; without it, ${percent(num(m.withoutStepRate))} of ${count(num(m.withoutStepCalls))}.`
    : `The traces don't show ${tool} failing less when ${step} ran first: what ${named} gave the agent is not known.`;
  // Calls that worked without the step: it is needed for some calls, not all, and the traces carry no arguments to say which.
  const worked = proven ? Math.round(num(m.withoutStepCalls) * (1 - num(m.withoutStepRate))) : 0;
  // Never have the tool do the step itself: the failure can be a check the agent is meant to pass (a review gate).
  const steps = [
    finding,
    worked > 0
      ? `Say when, not "always": ${count(worked)} of ${count(num(m.withoutStepCalls))} calls made without ${step} worked. Name the case that needs it (a status, a mode, an argument) where the agent decides to call ${tool}.`
      : `Make "run ${step} before ${tool}" stand out where the agent decides to call ${tool}: its description and the instructions that send the agent to it.`,
    lookups.length > 0
      ? `The agent ran ${listOf(lookups)} before ${step} each time: if ${step} is loaded on demand, load it together with ${tool}.`
      : owned === true
        ? `Have ${tool}'s error name ${step} as the next step, if it does not already.`
        : `If ${tool} comes with your harness and not your code, say it in the agent's instructions instead.`,
  ];
  return {
    what: proven
      ? `Have the agent run ${step} before the calls of ${tool} that need it, as it already does in the sessions where ${tool} works.`
      : `Find what ${named} gives the agent that ${tool}'s failed call lacked.`,
    steps,
    rule: "When doing a step first already makes a call work in some sessions, make that order the one the agent follows. Never make the tool skip a check the agent is meant to pass.",
    watch: `Calls of ${tool} made without ${step} first, and their failures: ${percent(num(m.withoutStepRate))} of ${count(num(m.withoutStepCalls))} ${over(issue)}.`,
    basis: proven ? "message" : "kind",
  };
}

/** Failed calls turned down at once, and the next call worked: the corrected arguments are known to the agent, not to the schema. */
function correctedSuggestion(
  issue: Issue,
  tool: string,
  segment: string | null,
): SessionSuggestion {
  const m = issue.metrics;
  const where = segment ? ` in ${segment}` : "";
  return {
    what: `Make ${tool}'s first call right${where}: its failed calls are turned down at once, and the corrected call works.`,
    steps: [
      `Compare a few failed calls${where} with the call that worked right after: the difference is what the first call got wrong.`,
      "If only one value is valid where the call is made, make the parameter optional or derive it; if the rule is fixed, state it in the input schema (a type, an enum, a format).",
      segment
        ? `Describe the parameter with an example, accept close matches (case, quotes, an id or a name), and check the schema ${segment} receives: some harnesses read unions and optional fields differently.`
        : "Describe the parameter with an example, and accept close matches where the meaning is clear (case, quotes, an id or a name).",
    ],
    rule: "When the agent's second call works, the right arguments are learnable. Make the first call the right one: derive what can be derived, state the rest in the schema.",
    watch: `Calls of ${tool}${where} turned down at once: ${count(segment ? num(m.segmentFailures) : issue.calls)} ${over(issue)}.`,
    basis: "message",
  };
}

/** One harness or agent failing far more: what its failures say against the others' calls. */
function segmentSuggestion(issue: Issue, tool: string): SessionSuggestion {
  const m = issue.metrics;
  const segment = str(m.segment) ?? "this harness";
  const others = str(m.otherSegments) ?? "the others";
  const message = str(m.message);
  const own =
    message !== null &&
    has(m.messageShare) &&
    m.messageShare >= MOSTLY &&
    num(m.otherMessageShare) < 0.1;
  const rejected =
    has(m.fastRejectShare) &&
    m.fastRejectShare >= MOSTLY &&
    m.fastRejectShare >= 2 * num(m.otherFastRejectShare);
  const larger =
    has(m.failedBytes) &&
    has(m.otherOkBytes) &&
    m.otherOkBytes > 0 &&
    (m.failedBytes >= 2 * m.otherOkBytes || m.failedBytes * 2 <= m.otherOkBytes);
  const findings = [
    own
      ? `In ${segment}, ${tool} fails with "${message}" (${percent(num(m.messageShare))} of its failures there), which ${others} almost never get.`
      : null,
    rejected
      ? `${percent(num(m.fastRejectShare))} of its failures in ${segment} came back before any work, against ${percent(num(m.otherFastRejectShare))} in ${others}: ${segment} sends arguments the tool turns down.`
      : null,
    larger
      ? `Its failed calls in ${segment} carry ${size(num(m.failedBytes))} of arguments, against ${size(num(m.otherOkBytes))} in the calls that work in ${others}.`
      : null,
  ].filter((finding): finding is string => finding !== null);
  const what = own
    ? `Make ${tool} accept what ${segment} sends, or tell ${segment} what to send: its calls fail with "${message}".`
    : rejected || larger
      ? `Add an example call to ${tool}'s description and tighten its schema, so ${segment} sends what ${others} send.`
      : `Find why ${tool} fails in ${segment} and not in ${others}: its failures there carry no reason.`;
  const steps =
    findings.length > 0
      ? [
          ...findings,
          `Check how ${segment} runs ${tool} (its instructions, permissions and sandbox) against ${others}.`,
        ]
      : [
          `Check how ${segment} runs ${tool}: its instructions, its permissions and its sandbox, against ${others}.`,
          `Open a few failed calls in ${segment} beside calls that worked in ${others} and compare what was sent.`,
          SEND_REASON,
        ];
  return {
    what,
    steps,
    rule: "One tool should work the same in every harness that calls it. A failure rate far above the others is in how that harness calls it, not in the tool's work.",
    watch: `Share of ${tool}'s calls failing in ${segment}: ${percent(num(m.rate))} of ${count(num(m.segmentCalls))}, against ${percent(num(m.otherRate))} in ${others}, ${over(issue)}.`,
    basis: findings.length > 0 ? "message" : "kind",
  };
}

/** A tool that changed from one day on: what changed with it (a message, a harness, the arguments), or that nothing around it did. */
function changeSuggestion(issue: Issue, tool: string): SessionSuggestion {
  const m = issue.metrics;
  const since = dayOf(num(m.since));
  const driver = str(m.driverSegment);
  const bytesMoved =
    has(m.bytesBefore) &&
    has(m.bytesAfter) &&
    m.bytesBefore > 0 &&
    (m.bytesAfter >= 1.5 * m.bytesBefore || m.bytesAfter * 1.5 <= m.bytesBefore);
  const bytesLine = bytesMoved
    ? `Its arguments changed with it: ${size(num(m.bytesBefore))} at the median before ${since}, ${size(num(m.bytesAfter))} since.`
    : null;
  if (m.measure === "latency") {
    const mix = driver !== null && num(m.driverShareAfter) - num(m.driverShareBefore) >= 0.3;
    const findings = [
      mix
        ? `${driver} makes ${percent(num(m.driverShareAfter))} of its calls since ${since}, against ${percent(num(m.driverShareBefore))} before: the slower calls may be ${driver}'s work, not a slower tool.`
        : null,
      bytesLine,
    ].filter((finding): finding is string => finding !== null);
    return {
      what:
        findings.length > 0
          ? `Check whether ${tool} got slower or got other work on ${since}, then fix what changed.`
          : `Find what made ${tool} slower on ${since}: the same harnesses send it the same size of work.`,
      steps: [
        ...findings,
        `Look at what changed on ${since} in ${tool}, its service or its configuration.`,
        "If the work itself grew, return at once with something to poll, so the agent does not wait on it.",
      ],
      rule: "A tool that takes far longer from one day on changed on that day, or got other work. Its time before is the level to come back to.",
      watch: `Median time the session waits on ${tool}: ${duration(num(m.after))} since ${since}, against ${duration(num(m.before))} before, ${over(issue)}.`,
      basis: findings.length > 0 ? "message" : "kind",
    };
  }
  const message = str(m.message);
  const newMessage = message !== null && num(m.messageShare) >= MOSTLY && num(m.messageBefore) <= 1;
  const rejected = has(m.fastRejectShare) && m.fastRejectShare >= MOSTLY;
  const fromOne =
    driver !== null &&
    num(m.driverShareOfFailures) >= 0.6 &&
    num(m.driverShareOfFailures) >= 1.5 * num(m.driverShareBefore);
  const findings = [
    newMessage
      ? `Since ${since} it fails with "${message}" (${percent(num(m.messageShare))} of its failures), a message it did not return before.`
      : null,
    rejected
      ? `${percent(num(m.fastRejectShare))} of its failures since ${since} came back before any work: the arguments changed, or the tool's checks did.`
      : null,
    fromOne
      ? `The rise is in ${driver}: ${percent(num(m.driverShareOfFailures))} of the failures since, against ${percent(num(m.driverShareBefore))} of its calls before.`
      : null,
    bytesLine,
  ].filter((finding): finding is string => finding !== null);
  return {
    what: rejected
      ? `Find what changed on ${since} in ${tool}'s input checks or in what the agent sends: its calls are turned down before any work.`
      : `Find what made ${tool} start failing on ${since}, and undo or fix it.`,
    steps: [
      ...findings,
      `Look at what changed on ${since} in ${tool}, its service or the agent's instructions.`,
      ...(findings.length === 0 ? [SEND_REASON] : []),
    ],
    rule: "A tool that fails far more from one day on changed on that day. Its rate before is the level to come back to.",
    watch: `Share of ${tool}'s calls failing: ${percent(num(m.after))} since ${since}, against ${percent(num(m.before))} before, ${over(issue)}.`,
    basis: findings.length > 0 ? "message" : "kind",
  };
}

/** The suggestion for one session issue and the fix kind it maps to (`sessionIssueFixKind`). */
export function sessionSuggestion(
  issue: Issue,
  kind: FixKind,
  ctx: SuggestionContext,
): SessionSuggestion {
  const tools = issue.toolIds.map(ctx.name);
  const tool = tools[0] ?? "the tool";
  const m = issue.metrics;
  const proof = fixProof(issue);
  const suggestion = ((): SessionSuggestion => {
    switch (issue.kind) {
      case "error_group":
      case "error_burst":
        // A bare code whose corrected call works: the rule is in the difference, not in a message to send.
        if (
          issue.kind === "error_group" &&
          proof?.kind === "corrected_call" &&
          issue.error?.noDetail
        )
          return correctedSuggestion(issue, tool, null);
        if (issue.error) return errorSuggestion(issue, kind, tool, ctx);
        return {
          what: `Make ${tool} say why it failed.`,
          steps: [`In ${tool}'s error, name what was wrong and what to send instead.`],
          rule: "An error should say what was wrong and what to send instead.",
          watch: `Failed calls of ${tool}: ${count(issue.calls)} ${inSessions(issue)} ${over(issue)}.`,
          basis: "kind",
        };
      case "retry_while_failing": {
        const argument = issue.hint?.argument;
        return {
          what: `Make ${tool}'s error say that calling again will not help.`,
          steps: [
            issue.error?.noDetail
              ? "Return the reason with the error: the agent repeats the call because the code does not say why it failed."
              : argument
                ? `Say in the error what to change before calling again: it is about ${argument}.`
                : "Say in the error what to change before calling again.",
            "Say whether the same call can ever work, in words the agent can act on.",
            "When the same arguments fail twice, return a final error that tells the agent to stop.",
          ],
          rule: "An agent retries when an error does not say whether a retry can work. Say it in the error.",
          watch: `Runs of failed calls of ${tool} in a row: ${count(issue.occurrences)} ${inSessions(issue)}, up to ${count(num(m.maxFailures))} failures each, ${over(issue)}.`,
          basis: argument && !issue.error?.noDetail ? "message" : "kind",
        };
      }
      case "repeated_call":
        return num(m.duplicates) > 0
          ? {
              what: `Stop ${tool} from being called again with the same arguments.`,
              steps: [
                `Say in ${tool}'s result that it is complete, so the agent does not ask again.`,
                "Return the earlier result at once when the same arguments come again in one session.",
              ],
              rule: "When an agent repeats a call it already made, the result did not tell it that it had the answer.",
              watch: `Calls of ${tool} that sent arguments already sent: ${count(num(m.duplicates))} ${inSessions(issue)} ${over(issue)}.`,
              basis: "kind",
            }
          : {
              what: `Let one call to ${tool} cover what takes a run of calls today.`,
              steps: [
                `Add an argument to ${tool} that takes a list, so one call covers many items.`,
                "Or return more per call (a larger page, the related records), so fewer calls are needed.",
                "Say in its description that one call can take several.",
              ],
              rule: "A run of the same call is one request the tool does not support yet. Offer it as one call.",
              watch: `Calls of ${tool} made one after another: ${count(issue.calls)} ${inSessions(issue)} ${over(issue)}.`,
              basis: "kind",
            };
      case "call_circle":
        return {
          what: `Offer one tool that does ${listOf(tools)} in one call.`,
          steps: [
            "Add a tool that takes what the first step needs and returns what the last step returns.",
            "Let it take a list, so one call covers every round the agent runs today.",
            `Say in the descriptions of the ${count(tools.length)} tools when to use the combined one.`,
          ],
          rule: "When an agent runs the same tools in the same order again and again, that order is one job. Give it one tool.",
          watch: `Rounds of these tools: ${count(num(m.repeats))} ${inSessions(issue)} ${over(issue)}.`,
          basis: "kind",
        };
      case "slow_call": {
        const usual =
          typeof m.maxTypicalMs === "number" ? `, against a usual ${duration(m.maxTypicalMs)}` : "";
        return {
          what: `Make ${tool} answer faster, or return at once with something to poll.`,
          steps: [
            `Find what makes the slow calls slow: the longest took ${duration(num(m.maxMs))}${usual}.`,
            "If the work cannot be faster, return a job id at once and add a tool that reads its result.",
            "Say in its description how long it can take, so the agent does not call it twice.",
          ],
          rule: "A call the agent waits on holds the whole session. Long work should return at once and be polled.",
          watch: `Time spent in slow calls of ${tool}: ${duration(issue.toolMs)} in ${plural(issue.calls, "call", "calls")} ${over(issue)}.`,
          basis: "kind",
        };
      }
      case "large_arguments":
        return {
          what:
            num(m.resent) > 0
              ? `Let ${tool} take only what changed, not the whole content again.`
              : `Let ${tool} take a reference instead of the content.`,
          steps:
            num(m.resent) > 0
              ? [
                  `Add an argument or a tool that takes the change alone: a patch, a range or a reference.`,
                  "Return an id for the stored content, so later calls point to it.",
                ]
              : [
                  "Accept an id, a path or a URL where the content already exists somewhere the tool can read.",
                  "Say in its description to pass the reference when there is one.",
                ],
          rule: "Whatever the agent sends as an argument stays in its context for every later model call. Pass references, not content.",
          watch: `Bytes sent to ${tool} in large arguments: ${size(issue.argsBytes)} in ${plural(issue.calls, "call", "calls")} ${over(issue)}.`,
          basis: "kind",
        };
      case "search_run": {
        const ended = num(m.endedWithoutCall);
        return {
          what: "Give the agent a tool for what these searches ask for, or a description that matches them.",
          steps: [
            "Open a few of these sessions and read what the agent searched for.",
            "If a tool already does it, rewrite its description in the words of the searches.",
            ended > 0
              ? `If none does, build it: ${plural(ended, "run", "runs")} of searches ended without any call.`
              : "If none does, build it.",
          ],
          rule: "When an agent searches several times in a row, the catalog did not answer in its words. A description should use the words the agent searches with.",
          watch: `Searches in a row with no call between: ${count(issue.calls)} in ${plural(issue.occurrences, "run", "runs")} ${over(issue)}.`,
          basis: "kind",
        };
      }
      case "guessed_tool": {
        const requested =
          typeof m.requested === "string" && m.requested.length > 0 ? m.requested : null;
        return {
          what: requested
            ? `Add ${requested} as a name for ${tool}.`
            : `Rename ${tool} to the name the agent asks for.`,
          steps: [
            requested
              ? `Rename ${tool} to ${requested}, or register ${requested} as an alias that runs it.`
              : `Register the name the agent asks for as an alias of ${tool}.`,
            "Name its sibling tools the same way, so the next guess is right too.",
          ],
          rule: "When an agent asks for a tool by a name it does not have, that name is the one it expects. Use it.",
          watch: `Calls that asked for ${requested ?? "the other name"}: ${count(issue.calls)} ${over(issue)}.`,
          basis: "kind",
        };
      }
      case "recovery_path":
        return recoverySuggestion(
          issue,
          tool,
          tools.slice(1),
          ctx.owns?.(issue.toolIds[0] ?? "") ?? null,
        );
      case "segment_outlier":
        return proof?.kind === "corrected_call"
          ? correctedSuggestion(issue, tool, str(m.segment))
          : segmentSuggestion(issue, tool);
      case "change_point":
        return changeSuggestion(issue, tool);
      case "run_no_answer": {
        // Never a fix (`sessionIssueFixKind` gives none): what to look at, should it be asked for.
        const limit = typeof m.limitMs === "number" ? duration(m.limitMs) : null;
        return {
          what: limit
            ? `Find what stops runs at ${limit} before the model answers.`
            : "Find what stops these runs before the model answers.",
          steps: [
            limit
              ? `Look for a ${limit} timeout in the gateway, the function or the agent's own budget.`
              : "Look for a client timeout, an abort signal or the agent's own budget.",
            typeof m.driverCalls === "number"
              ? `Read a few runs with ${count(m.driverCalls)} or more tool calls: they end this way far more often.`
              : "Read a few of the runs that stopped.",
            "Return an error when it happens, so the run is not silent.",
          ],
          rule: "A run that ends with no answer and no error is a failure the user sees and the traces do not name. Make it say so.",
          watch: `Runs that ended without an answer: ${count(issue.occurrences)} ${over(issue)}.`,
          basis: "kind",
        };
      }
      case "answer_truncated":
        // Never a fix (`sessionIssueFixKind` gives none): what to look at, should it be asked for.
        return {
          what:
            typeof m.outputLimit === "number"
              ? `Find where answers stop at ${count(m.outputLimit)} output tokens.`
              : "Find where answers stop at the output limit.",
          steps: [
            "Look at the output limit the agent sets on these model calls.",
            "Raise it where answers are cut, or ask for a shorter answer there.",
          ],
          rule: "An answer cut at the limit reaches the user or the next step half done. The limit should fit the answer asked for.",
          watch: `Model calls cut at the output limit: ${count(num(m.truncatedCalls))} ${over(issue)}.`,
          basis: "kind",
        };
      case "hidden_error":
        return {
          what: `Make ${tool} report its failures as errors.`,
          steps: [
            `Find where ${tool} returns an error message in a successful result.`,
            "Return an error status there instead, with the error's class.",
          ],
          rule: "A failure sent as a success is counted as one: the agent goes on, and no error count sees it.",
          watch: `Calls of ${tool} that hide an error in a successful result: ${count(issue.occurrences)} ${over(issue)}.`,
          basis: "kind",
        };
      case "never_works":
        return {
          what: `Remove ${tool} from the agent, or make its call work first.`,
          steps: [
            `Read why ${tool}'s calls fail: no call of it worked in the window.`,
            `Until it works, take ${tool} out of the agent's tools, so the agent does not try it.`,
          ],
          rule: "A tool that never works costs a call, its wait and a model step each time, and gives nothing back.",
          watch: `Failed calls of ${tool}: ${count(issue.calls)} ${inSessions(issue)} ${over(issue)}.`,
          basis: "kind",
        };
      case "time_limit_cut":
        return {
          what: "Find the limit that stops these runs, and what keeps them working that long.",
          steps: [
            "Look for a timeout at the length these runs stop at: a gateway, a function or the agent's own budget.",
            "Read a few of the runs to see where the time goes before the stop.",
          ],
          rule: "A run stopped at its limit returns nothing, however much it did.",
          watch: `Runs that stop at the limit while still working: ${count(issue.occurrences)} ${over(issue)}.`,
          basis: "kind",
        };
      case "tool_pending":
        // Never a fix (`sessionIssueFixKind` gives none): what to look at.
        return {
          what: "Find what ends these runs before the tool they asked for starts.",
          steps: [
            "Look for a step limit in the agent's loop: a run that stops right after the model asks for a tool has often used its last step.",
            "Keep the last step for an answer, or raise the limit. If there is no limit, look for a crash or a restart at that time.",
            "Return an error when a run is stopped, so the run is not silent.",
          ],
          rule: "A run must end on an answer or on an error. A request for a tool that never runs is neither.",
          watch: `Runs that stopped before a tool ran: ${count(issue.occurrences)} ${over(issue)}.`,
          basis: "kind",
        };
      case "empty_answer":
        // Never a fix (`sessionIssueFixKind` gives none): what to look at.
        return {
          what: "Ask the model again when its last message is empty.",
          steps: [
            "Check the last message before the run ends. When it has no text, call the model once more and ask for the answer.",
            num(m.reasoningOnlyRuns) > 0
              ? `Leave room for the answer after the reasoning: ${plural(num(m.reasoningOnlyRuns), "run", "runs")} wrote only reasoning.`
              : "Read a few of these runs to see what came before the empty message, such as a tool result that already looked like the answer.",
            "If there is still no text, tell the person that there is no answer.",
          ],
          rule: "A person who gets an empty message got no answer, even when the run ended normally.",
          watch: `Runs that ended on an empty answer: ${count(issue.occurrences)} ${over(issue)}.`,
          basis: "kind",
        };
      case "costlier_model":
        return {
          what: "Find out whether the cheaper model answers this task as well as the costlier one.",
          steps: [
            "Read a few runs of the task on each of the two models.",
            "Where the answers are as good, set the cheaper model for this task.",
          ],
          rule: "A model is chosen for a task, not for an agent. A task a cheaper model does as well should run on it.",
          watch: `Runs of the task on the costlier model: ${count(issue.occurrences)} ${over(issue)}.`,
          basis: "kind",
        };
      case "fixed_call":
        return {
          what: `Find out whether the model call before ${tool} decides anything.`,
          steps: [
            `Look at the runs that call ${tool} and nothing else.`,
            "Where the call and its arguments do not depend on the model, make the call without it.",
          ],
          rule: "A model call that always makes the same call decides nothing, and is paid for in tokens and time.",
          watch: `Runs that pay a model call to make one call of ${tool}: ${count(issue.occurrences)} ${over(issue)}.`,
          basis: "kind",
        };
      case "chained_calls":
        return {
          what: `Find out whether ${tool} and ${tools[1] ?? "the tool after it"} can run as one tool.`,
          steps: [
            `Look at the model call between ${tool} and ${tools[1] ?? "the tool after it"}.`,
            "Where it only passes the first result on, one tool can run both.",
          ],
          rule: "A model call between two tools that always run one after the other decides nothing.",
          watch: `Model calls between ${tool} and ${tools[1] ?? "the tool after it"}: ${count(issue.occurrences)} ${over(issue)}.`,
          basis: "kind",
        };
      case "context_growth":
        return {
          what:
            typeof m.growthTool === "string"
              ? `Keep less of ${m.growthTool}'s results in the context.`
              : "Keep less in the context as runs go on.",
          steps: [
            "Read a few of the runs that grow: see which tool results stay in the context.",
            "Cap or page large tool results, or summarize earlier steps.",
          ],
          rule: "Each step re-reads the whole context: what stays in it is paid again at every step.",
          watch: `Runs whose context keeps growing: ${count(issue.occurrences)} ${over(issue)}.`,
          basis: "kind",
        };
      case "ended_on_failure": {
        const bare = num(m.noDetail);
        return {
          what: `Make ${tool}'s error say what to do next: sessions stop at it.`,
          steps: [
            "Say in the error what the agent can try (another tool, another argument), or that it should tell the user.",
            bare > 0
              ? `Return the reason with the error: ${plural(bare, "session", "sessions")} ended on an error with no reason.`
              : "If the failure is final, say so in words the agent can pass on to the user.",
          ],
          rule: "The last thing a session does should not be a failed call. An error should always leave the agent a next step.",
          watch: `Sessions that ended on a failed call of ${tool}: ${count(issue.sessions)} ${over(issue)}.`,
          basis: "kind",
        };
      }
    }
  })();
  return {
    ...suggestion,
    steps: suggestion.steps.slice(0, MAX_SUGGESTION_STEPS),
    ...(SMALL_CHANGE[kind] ?? {}),
    ...(proof ? { proof: proof.text } : {}),
  };
}

/**
 * What "Copy prompt" puts on the clipboard for a session issue's fix: the
 * issue with its numbers, the change and its steps, the rule and how to check
 * it, ready to paste into the customer's own coding agent. Deterministic.
 */
export function sessionFixPrompt(input: {
  title: string;
  claims: readonly string[];
  tools: readonly string[];
  suggestions: readonly SessionSuggestion[];
}): string {
  const lines = [
    `Ratel found a change that would make this agent better: ${input.title}.`,
    "",
    "## Problem",
  ];
  for (const claim of input.claims) lines.push(`- ${claim}`);
  if (input.tools.length > 0) lines.push(`Tools involved: ${input.tools.join(", ")}`);
  input.suggestions.forEach((suggestion, index) => {
    lines.push("", index === 0 ? "## Change" : "## Also", suggestion.what);
    suggestion.steps.forEach((step, at) => {
      lines.push(`${at + 1}. ${step}`);
    });
    if (index === 0) lines.push("", "## Why", suggestion.rule);
    if (index === 0 && suggestion.proof)
      lines.push("", "## Already works in your traces", suggestion.proof);
    if (index === 0 && suggestion.undo) lines.push("", "## To undo", suggestion.undo);
    lines.push(
      "",
      index === 0 ? "## How to check" : "How to check:",
      `${suggestion.watch} It should drop after the change.`,
    );
  });
  return lines.join("\n");
}
