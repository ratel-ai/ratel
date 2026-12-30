import type { Config } from "@/config";
import { ratelBudgetCostFor } from "@/lib/ingest/pricing";
import { CLOSED_QUESTION_ABOUT } from "@/lib/readings/decisions/closed-questions";
import { resolveDecisionEngine } from "@/lib/readings/decisions/engine";
import type { CorpusEntry, JudgeCase, JudgeFraming } from "@/lib/readings/decisions/judge";
import { judgeFromConfig } from "@/lib/readings/decisions/resolve";
import { buildNamesPrompt, parseNames } from "@/lib/readings/intent-engine/names";
import { namesCompleteOver } from "@/lib/readings/intent-engine/names-job";
import { claudeFor, models } from "@/lib/readings/models";
import { modelIdFor, resolveModelVendor } from "@/lib/readings/models/config";
import { explainModelError } from "@/lib/readings/models/explain";
import { featureRow, isFeature } from "@/lib/readings/models/features";
import { topicNamerOver } from "@/lib/readings/topics/job";
import { askCases, TOPIC_FRAMING, topicOptions } from "@/lib/readings/topics/place";
import { SENTIMENT_FRAMING, SENTIMENT_OPTIONS } from "@/lib/readings/topics/sentiment";
import {
  askHash,
  decisionCases,
  decisionOptions,
  WORKFLOW_FRAMING,
} from "@/lib/readings/trace-signals/workflows/decide";
import { buildLabelPrompt, parseLabel } from "@/lib/readings/trace-signals/workflows/label";
import { labelCompleteOver } from "@/lib/readings/trace-signals/workflows/label-job";
import {
  analyse,
  analystDepsOver,
  parseAnalystResponse,
} from "@/lib/synthesis/match-quality/analyst";
import { buildAnalystPrompt } from "@/lib/synthesis/match-quality/context";
import { alertWordsRequest, parseAlertWords } from "@/lib/views/alerts/words";
import { describeSide } from "@/lib/views/eval-gate/judge";
import {
  resolveEvalModels,
  resolveTaskJudge,
  resolveTestDraftModel,
} from "@/lib/views/eval-gate/models";
import { recordedView } from "@/lib/views/eval-gate/simulate";
import {
  DRAFT_BUDGET_USD,
  DRAFT_MAX_TOKENS,
  draftModelFromEnv,
} from "@/lib/views/fix-drafts/model";
import { HARNESS_METHODS } from "@/lib/views/harness/methods";
import {
  checkAnswer,
  JUDGE_MAX_TOKENS,
  JUDGE_SCHEMA,
  judgePrompt,
} from "@/lib/views/health/issue-judge/judge";
import { agentModelOn } from "@/lib/views/mcp-evals/agent/claude";
import { systemPrompt as agentSystemPrompt } from "@/lib/views/mcp-evals/agent/reference-agent";
import { applyEdits } from "@/lib/views/prompt-edits/domain/edit";
import { draftPrompt, parseReply } from "@/lib/views/prompt-edits/draft";
import { PROMPT_EDIT_MAX_TOKENS, promptDraftModelFromEnv } from "@/lib/views/prompt-edits/model";
import { parseScorerWords, scorerWordsRequest } from "@/lib/views/scorers/words";
import { testProposalSchema } from "@/lib/views/task-evals/test-proposal";
import * as F from "./fixtures";

/**
 * The live feature check (ADR-0018): each feature that calls a model, through its own prompt and
 * its own answer reader, on one small example a working model gets right. No database: only the
 * model call. Run by `scripts/model-features.mts` against each vendor; tested on canned answers.
 */

export interface Target {
  config: Config;
  /** `production`, so no stand-in model answers. */
  environment: string;
  /** For the decision engines (tests). */
  fetch?: typeof fetch;
}

export interface CheckResult {
  id: string;
  label: string;
  ok: boolean;
  /** What the feature read out of the answer, in a few words; or why it failed. */
  answer: string;
  /** Not run: the feature's own job refuses this model, a known limit rather than a fault. */
  refused?: boolean;
  /** The vendor's key, login or address failed: every other check on it would fail the same way. */
  vendorDown?: boolean;
}

export interface Check {
  id: string;
  label: string;
  /** The feature it runs, for the error sentence. */
  feature: string;
  kind: "text" | "decision";
  /** Costs much more than the others; `--skip=costly` leaves out every check marked so. */
  costly?: boolean;
  run(target: Target): Promise<{ ok: boolean; answer: string; refused?: boolean }>;
}

const short = (text: string, length = 60) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

const at = (target: Target) => ({ config: target.config, environment: target.environment });

function textModel(feature: Parameters<typeof models.text>[0], target: Target) {
  const model = models.text(feature, at(target));
  if (!model) throw new NoModel(feature);
  return model;
}

/** The vendor has no model for this feature: a setup, not a call, is missing. */
class NoModel extends Error {
  constructor(feature: string) {
    super(`no model for ${feature}: set MODEL or the feature's own`);
  }
}

/**
 * The budget rule of `views/fix-drafts/job.ts`, which reserves a draft's budget only when the
 * model is a `claude-sonnet-*` priced within `DRAFT_BUDGET_USD` for this prompt; any other model's
 * draft is `budget_refused` before a call. Kept in step with the job by hand: it is main's code.
 */
export function draftBudgetAllows(model: string, system: string, user: string): boolean {
  const inputBound = Buffer.byteLength(system + user, "utf8") + 1024;
  const worstCost = ratelBudgetCostFor(model, {
    input_tokens: inputBound,
    output_tokens: DRAFT_MAX_TOKENS,
  });
  return /^claude-sonnet-/.test(model) && worstCost !== null && worstCost <= DRAFT_BUDGET_USD;
}

/* - Text and chat ----------------------------------------------------------- */

const TEXT_CHECKS: Check[] = [
  {
    id: "workflow_label",
    label: "Workflow name",
    feature: "workflow_label",
    kind: "text",
    async run(target) {
      const { system, user } = buildLabelPrompt(F.LABEL_INPUT);
      const raw = await labelCompleteOver(textModel("workflow_label", target))(system, user);
      const label = parseLabel(raw);
      return label?.name
        ? { ok: true, answer: label.name }
        : { ok: false, answer: `unreadable label: ${short(raw)}` };
    },
  },
  {
    id: "intent_names",
    label: "Intent names",
    feature: "intent_names",
    kind: "text",
    async run(target) {
      const { system, user } = buildNamesPrompt(F.NAME_INPUTS);
      const raw = await namesCompleteOver(textModel("intent_names", target))(system, user, false);
      const keys = new Set(F.NAME_INPUTS.map((input) => input.key));
      const names = parseNames(raw, keys);
      const named = [...keys].map((key) => names.get(key)?.name).filter(Boolean);
      return named.length === keys.size
        ? { ok: true, answer: named.join(" · ") }
        : { ok: false, answer: `named ${named.length} of ${keys.size}: ${short(raw)}` };
    },
  },
  {
    id: "topics_names",
    label: "Topic names",
    feature: "topics_names",
    kind: "text",
    async run(target) {
      const topics = await topicNamerOver(textModel("topics_names", target))(F.NAMING_GROUPS);
      return topics && topics.length > 0
        ? { ok: true, answer: topics.map((topic) => topic.name).join(" · ") }
        : { ok: false, answer: "no topic named" };
    },
  },
  {
    id: "match_quality_analyst",
    label: "Match-quality analyst",
    feature: "match_quality_analyst",
    kind: "text",
    costly: true,
    async run(target) {
      const deps = analystDepsOver(textModel("match_quality_analyst", target));
      const result = await analyse(F.ANALYST_CONTEXT, deps);
      const headline = result.diagnosis.headline;
      return headline && result.proposals.length > 0
        ? { ok: true, answer: `${short(headline, 50)} (${result.proposals.length} proposals)` }
        : { ok: false, answer: `no diagnosis or proposal: ${short(headline || "empty")}` };
    },
  },
  {
    id: "eval_gate_fix_draft",
    label: "Fix draft",
    feature: "eval_gate_fix_draft",
    kind: "text",
    async run(target) {
      const draft = draftModelFromEnv(target.config, target.environment, F.ANALYST_CONTEXT.corpus);
      if (!draft) throw new NoModel("eval_gate_fix_draft");
      const { system, user } = buildAnalystPrompt(F.ANALYST_CONTEXT);
      if (!draftBudgetAllows(draft.model, system, user))
        return {
          ok: false,
          refused: true,
          answer: `refused: the fix-draft job reserves a budget only for a priced Claude Sonnet model, not ${draft.model}`,
        };
      const reply = await draft.complete({ system, user, maxTokens: DRAFT_MAX_TOKENS });
      const corpus = F.ANALYST_CONTEXT.corpus;
      const result = parseAnalystResponse(
        reply.text,
        new Set(corpus.map((entry) => entry.entryId)),
        new Map(corpus.map((entry) => [entry.entryId, entry.searchable])),
      );
      const first = result.proposals[0];
      return first
        ? { ok: true, answer: `${first.entryId}: ${short(first.searchableDescription, 45)}` }
        : { ok: false, answer: "no proposal" };
    },
  },
  {
    id: "prompt_edit_draft",
    label: "Prompt edit draft",
    feature: "prompt_edit_draft",
    kind: "text",
    async run(target) {
      const model = promptDraftModelFromEnv(target.config, target.environment);
      if (!model) throw new NoModel("prompt_edit_draft");
      const group = F.PROMPT_EDIT_GROUP;
      const reply = await model.complete({
        ...draftPrompt(group),
        maxTokens: PROMPT_EDIT_MAX_TOKENS,
      });
      const parsed = parseReply(reply.text);
      if (!parsed) return { ok: false, answer: `not the schema's JSON: ${short(reply.text)}` };
      const applied = applyEdits(group.prompt.text, parsed.edits);
      return applied.ok
        ? { ok: true, answer: short(parsed.rationale || "the edit applies", 60) }
        : { ok: false, answer: applied.reason };
    },
  },
  ...Object.values(HARNESS_METHODS).flatMap(({ calls }) =>
    calls.map(
      ({ feature, label, example }): Check => ({
        id: feature,
        label,
        feature,
        kind: "text",
        async run(target) {
          const { read, ...request } = example;
          const reply = await textModel(feature, target).complete(request);
          const answer = read(reply.text);
          return answer
            ? { ok: true, answer: short(answer) }
            : { ok: false, answer: `not the schema's JSON: ${short(reply.text)}` };
        },
      }),
    ),
  ),
  ...(["eval_gate_replay", "eval_gate_what_if"] as const).map(
    (feature): Check => ({
      id: feature,
      label: feature === "eval_gate_replay" ? "Eval gate: replay" : "Eval gate: What-if",
      feature,
      kind: "text",
      async run(target) {
        const agent = resolveEvalModels(
          target.config,
          "eval_gate_judge",
          target.environment,
          feature,
        ).agent?.({ recordedModel: null, recorded: [] });
        if (!agent) throw new NoModel(feature);
        const reply = await agent.next({
          system: F.TRAVEL_SYSTEM,
          tools: F.TRAVEL_TOOLS,
          messages: [{ role: "user", text: F.TRAVEL_ASK }],
        });
        const call = reply.calls[0];
        if (!call) return { ok: false, answer: `no tool call: ${short(reply.text)}` };
        if (call.name !== "find_booking") return { ok: false, answer: `called ${call.name}` };
        // The booking reference the person gave, not a value copied out of the tool's schema.
        return call.args.reference === "ABC123"
          ? { ok: true, answer: `called find_booking ${JSON.stringify(call.args)}` }
          : {
              ok: false,
              answer: `called find_booking without the reference ABC123: ${short(JSON.stringify(call.args), 50)}`,
            };
      },
    }),
  ),
  {
    id: "mcp_eval_agent",
    label: "Reference agent of MCP server evals",
    feature: "mcp_eval_agent",
    kind: "text",
    async run(target) {
      const claude = claudeFor("mcp_eval_agent", at(target));
      if (!claude) {
        return { ok: false, refused: true, answer: "the reference agent runs on Claude only" };
      }
      const { content } = await agentModelOn(claude).create(
        {
          max_tokens: 2_000,
          system: agentSystemPrompt(new Date().toISOString().slice(0, 10)),
          messages: [{ role: "user", content: F.TRAVEL_ASK }],
          tools: F.TRAVEL_TOOLS.map(({ name, description, parameters }) => ({
            name,
            description,
            input_schema: { ...parameters, type: "object" as const },
          })),
        },
        AbortSignal.timeout(60_000),
      );
      const call = content.find((block) => block.type === "tool_use");
      return call?.name === "find_booking"
        ? { ok: true, answer: `called find_booking ${JSON.stringify(call.input)}` }
        : { ok: false, answer: call ? `called ${call.name}` : "no tool call" };
    },
  },
  {
    id: "eval_gate_stand_in",
    label: "Eval gate: tool and person stand-ins",
    feature: "eval_gate_stand_in",
    kind: "text",
    async run(target) {
      const models = resolveEvalModels(target.config, "eval_gate_judge", target.environment);
      if (!models.tool) throw new NoModel("eval_gate_stand_in");
      const tool = await models.tool.answer({
        tool: F.TRAVEL_TOOLS[0] ?? null,
        name: "find_booking",
        args: { reference: "ABC123" },
        examples: [],
      });
      const person = await models.person?.write({
        description: "A traveller who wants a window seat on booking ABC123.",
        messages: [
          { role: "user", text: F.TRAVEL_ASK },
          { role: "assistant", text: "Which seat would you like, and on which flight?", calls: [] },
        ],
      });
      const ok = tool.content.trim().length > 0 && (person?.text.trim().length ?? 0) > 0;
      return {
        ok,
        answer: ok
          ? `tool: ${short(tool.content, 30)} · person: ${short(person?.text ?? "", 30)}`
          : "an empty answer",
      };
    },
  },
  ...(["eval_gate_judge", "eval_gate_task_judge"] as const).map(
    (feature): Check => ({
      id: feature,
      label: feature === "eval_gate_judge" ? "Eval gate: judge" : "Eval gate: task judge",
      feature,
      kind: "text",
      async run(target) {
        const judge =
          feature === "eval_gate_judge"
            ? resolveEvalModels(target.config, "eval_gate_judge", target.environment).judge
            : resolveTaskJudge(target.config);
        if (!judge) throw new NoModel(feature);
        const run = describeSide(recordedView(F.TRAVEL_RUN));
        const verdict = await judge.judge({ criteria: F.TRAVEL_CRITERIA, run });
        return verdict.pass
          ? { ok: true, answer: "pass, as expected" }
          : { ok: false, answer: "fail, on a run that meets the criteria" };
      },
    }),
  ),
  {
    id: "eval_gate_task_test_draft",
    label: "Eval gate: test draft",
    feature: "eval_gate_task_test_draft",
    kind: "text",
    async run(target) {
      const model = resolveTestDraftModel(target.config);
      if (!model) throw new NoModel("eval_gate_task_test_draft");
      const input = JSON.stringify({
        taskId: F.TRAVEL_RUN.taskId,
        ask: F.TRAVEL_ASK,
        run: F.TRAVEL_RUN,
        scorers: [],
        messages: [],
      });
      const reply = await model.draft(input);
      const text = reply.text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return { ok: false, answer: `not JSON: ${short(text)}` };
      }
      const proposal = testProposalSchema.safeParse(parsed);
      return proposal.success
        ? { ok: true, answer: proposal.data.name }
        : { ok: false, answer: `not a test: ${short(proposal.error.issues[0]?.message ?? "")}` };
    },
  },
  {
    id: "session_issue_judge",
    label: "Session issue judge",
    feature: "session_issue_judge",
    kind: "text",
    async run(target) {
      const model = textModel("session_issue_judge", target);
      const reply = await model.complete({
        ...judgePrompt(F.JUDGE_CASE),
        schema: JUDGE_SCHEMA,
        effort: "low",
        maxTokens: JUDGE_MAX_TOKENS,
        maxRetries: 0,
      });
      const answer = checkAnswer(reply.text, F.JUDGE_CASE.sessions);
      if (!answer) return { ok: false, answer: `unreadable answer: ${short(reply.text)}` };
      return answer.citations.length > 0 && answer.verdict === "real"
        ? { ok: true, answer: short(answer.cause ?? answer.problem) }
        : { ok: false, answer: `${answer.verdict}, ${answer.citations.length} valid citations` };
    },
  },
  {
    id: "alert_draft",
    label: "Alert from words",
    feature: "alert_draft",
    kind: "text",
    async run(target) {
      const model = textModel("alert_draft", target);
      const reply = await model.complete({
        ...alertWordsRequest("Tell me when more than 5% of runs fail in an hour."),
        effort: "low",
        maxTokens: 400,
        maxRetries: 0,
      });
      const parsed = parseAlertWords(reply.text);
      return parsed.ok
        ? { ok: true, answer: parsed.draft.name }
        : { ok: false, answer: `not an alert: ${short(reply.text)}` };
    },
  },
  {
    id: "scorer_draft",
    label: "Scorer from words",
    feature: "scorer_draft",
    kind: "text",
    async run(target) {
      const model = textModel("scorer_draft", target);
      const reply = await model.complete({
        ...scorerWordsRequest("A support agent for an online shop that refunds orders."),
        effort: "low",
        maxTokens: 500,
        maxRetries: 0,
      });
      const parsed = parseScorerWords(reply.text);
      return parsed.ok
        ? { ok: true, answer: parsed.draft.name }
        : { ok: false, answer: `not a scorer: ${short(reply.text)}` };
    },
  },
];

/* - Decisions --------------------------------------------------------------- */

const caseOf = (id: string, query: string): JudgeCase => ({
  id,
  query,
  shortlist: [],
  assumed: "",
  stratum: "control",
});

function decision(
  id: string,
  label: string,
  build: () => {
    framing?: JudgeFraming;
    options: CorpusEntry[];
    cases: JudgeCase[];
    expected: string;
  },
): Check {
  return {
    id,
    label,
    feature: id,
    kind: "decision",
    async run(target) {
      const { framing, options, cases, expected } = build();
      const judge = judgeFromConfig(target.config, {
        feature: id,
        ...(framing ? { framing } : {}),
        ...(target.fetch ? { fetchImpl: target.fetch } : {}),
      });
      if (!judge) throw new NoModel(id);
      const [verdict] = await judge.judge(cases, options);
      const chosen = verdict?.entryId || "";
      const leaning = chosen || verdict?.runnerUp || "";
      const confidence =
        verdict?.confidence === undefined ? "" : ` (${verdict.confidence.toFixed(2)})`;
      if (leaning !== expected)
        return { ok: false, answer: `chose ${leaning || "nothing"}, not ${expected}${confidence}` };
      // Below the threshold the engine abstains and the feature stores the ask as unclear, so a
      // right leaning is still no answer.
      return chosen
        ? { ok: true, answer: `${chosen}${confidence}` }
        : { ok: false, answer: `${leaning}, but below the confidence threshold${confidence}` };
    },
  };
}

/** The outcome questions' check: how the person took the turn before this message. */
const OUTCOME_CHECK_QUESTION =
  "The person sent this message after the agent's last turn. Were they satisfied with that turn?";
const outcomeOption = (entryId: string, name: string, description: string): CorpusEntry => ({
  entryId,
  name,
  description,
  searchable: description,
  source: "description",
  matchesAgentDescription: false,
  tags: [],
});
const OUTCOME_CHECK_OPTIONS: readonly CorpusEntry[] = [
  outcomeOption(
    "satisfied",
    "Satisfied",
    "The person is satisfied: they thank the agent or move on to something new.",
  ),
  outcomeOption(
    "unsatisfied",
    "Unsatisfied",
    "The person is frustrated: they say the agent got it wrong or that something still does not work.",
  ),
];

/** The issue judge's check of a cause: a yes or no question about one session's steps. */
const ISSUE_CHECK_OPTIONS: readonly CorpusEntry[] = [
  outcomeOption("yes", "Yes", "Yes: the session's steps show it."),
  outcomeOption("no", "No", "No: the session's steps do not show it."),
];

const DECISION_CHECKS: Check[] = [
  decision("match_quality_judge", "Decision: which tool", () => ({
    options: F.TOOL_CORPUS,
    cases: [caseOf("q1", F.TOOL_ASK)],
    expected: F.TOOL_EXPECTED,
  })),
  decision("workflow_decide", "Decision: which workflow", () => ({
    framing: WORKFLOW_FRAMING,
    options: decisionOptions(F.WORKFLOWS, F.WORKFLOW_LABELS),
    cases: decisionCases([{ ask: F.WORKFLOW_ASK, turns: [] }]),
    expected: F.WORKFLOW_EXPECTED,
  })),
  decision("topics_place", "Decision: which topic", () => ({
    framing: TOPIC_FRAMING,
    options: topicOptions(F.TOPICS),
    cases: askCases([{ hash: askHash({ ask: F.TOPIC_ASK }), text: F.TOPIC_ASK }]),
    expected: F.TOPIC_EXPECTED,
  })),
  decision("topics_sentiment", "Decision: sentiment", () => ({
    framing: SENTIMENT_FRAMING,
    options: [...SENTIMENT_OPTIONS],
    cases: askCases([{ hash: askHash({ ask: F.SENTIMENT_ASK }), text: F.SENTIMENT_ASK }]),
    expected: F.SENTIMENT_EXPECTED,
  })),
  decision("outcome_questions", "Decision: how a turn was taken", () => ({
    framing: { about: CLOSED_QUESTION_ABOUT, question: OUTCOME_CHECK_QUESTION },
    options: [...OUTCOME_CHECK_OPTIONS],
    cases: askCases([{ hash: askHash({ ask: F.SENTIMENT_ASK }), text: F.SENTIMENT_ASK }]),
    expected: F.OUTCOME_EXPECTED,
  })),
  decision("session_issue_check", "Decision: a cause in a session", () => ({
    framing: { about: CLOSED_QUESTION_ABOUT, question: F.ISSUE_CHECK_QUESTION },
    options: [...ISSUE_CHECK_OPTIONS],
    cases: askCases([
      { hash: askHash({ ask: F.ISSUE_CHECK_SESSION }), text: F.ISSUE_CHECK_SESSION },
    ]),
    expected: "yes",
  })),
  decision("session_issue_reads", "Decision: a fixed read of a run", () => ({
    framing: {
      about: CLOSED_QUESTION_ABOUT,
      question: `Is this statement true of the run? ${F.READ_CHECK_STATEMENT}`,
    },
    options: [...ISSUE_CHECK_OPTIONS],
    cases: askCases([
      { hash: askHash({ ask: F.ISSUE_CHECK_SESSION }), text: F.ISSUE_CHECK_SESSION },
    ]),
    expected: "yes",
  })),
  decision("session_issue_found", "Decision: an issue the agent proposed", () => ({
    framing: { about: CLOSED_QUESTION_ABOUT, question: F.FOUND_CHECK_QUESTION },
    options: [...ISSUE_CHECK_OPTIONS],
    cases: askCases([
      { hash: askHash({ ask: F.ISSUE_CHECK_SESSION }), text: F.ISSUE_CHECK_SESSION },
    ]),
    expected: "yes",
  })),
];

export const CHECKS: readonly Check[] = [...TEXT_CHECKS, ...DECISION_CHECKS];

/** The model a check's feature runs on with this target, for the sentence that tells its failure. */
function modelOf(check: Check, target: Target): string {
  if (check.kind === "decision") return resolveDecisionEngine(target.config)?.model ?? "its model";
  const vendor = resolveModelVendor(target.config, target.environment);
  if (!vendor || !isFeature(check.feature)) return "its model";
  return modelIdFor(featureRow(check.feature), vendor, target.config) ?? "its model";
}

/** One check, with any failure told in the words the log and Settings > Models use. */
export async function runCheck(check: Check, target: Target): Promise<CheckResult> {
  try {
    const { ok, answer, refused } = await check.run(target);
    return { id: check.id, label: check.label, ok, answer, ...(refused ? { refused } : {}) };
  } catch (error) {
    const answer =
      error instanceof NoModel
        ? error.message
        : explainModelError(
            {
              feature: check.feature,
              model: modelOf(check, target),
              error,
              kind:
                isFeature(check.feature) && featureRow(check.feature).kind === "decision"
                  ? "decision"
                  : "text",
            },
            at(target),
          );
    const vendorDown = !(error instanceof NoModel) && VENDOR_DOWN.test(answer);
    return {
      id: check.id,
      label: check.label,
      ok: false,
      answer,
      ...(vendorDown ? { vendorDown } : {}),
    };
  }
}

/**
 * The sentences of `explainModelError` that are about the vendor, not the feature's model: a login
 * missing, a key refused (401), no credit (402), the address unreachable.
 */
const VENDOR_DOWN = /login is missing|refused the key in|has no credit left|couldn't reach/;
