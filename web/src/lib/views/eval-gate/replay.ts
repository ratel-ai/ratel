import { costFor, type PriceBook, priceFor } from "@/lib/ingest/pricing";
import { getLogger } from "@/lib/platform/logger";
import type { ModelCall } from "./calls";
import { CANT_SIMULATE, notEnabledReason } from "./method";
import {
  AGENT_MAX_TOKENS,
  type AgentModel,
  type AgentReply,
  type EvalModels,
  estimateTokens,
  ModelNotEnabled,
  ModelRefused,
  type PersonModel,
  type ReplayCall,
  type ReplayMessage,
  recordBudgetRefusal,
  SMALL_MAX_TOKENS,
  type SpendMeter,
  type ToolStandIn,
} from "./models";
import {
  type RecordedCall,
  type Recording,
  recordedScenario,
  type ScenarioBuilder,
  type ScenarioRequest,
} from "./scenario";
import type {
  CraftedToolDef,
  FixChange,
  ReplayFacts,
  ReplayStop,
  ReplayTranscriptStep,
  RunRecord,
  RunView,
  SideTrace,
  ToolAnswerReason,
  ToolAnswerSource,
  ToolDef,
} from "./types";

/**
 * Model-in-the-loop replay (RC-61): a stored run's recorded conversation,
 * given back to a model with and without the fix, to see what it does next.
 *
 * A run's model calls (`calls.ts`) are its decision points. The replay starts
 * at the first one, with the same conversation so far and the same system
 * prompt, offers every tool the run was offered, and asks the model for its
 * next action until it answers or hits the step cap. A tool call is answered
 * from the recording when it matches one (the same tool and the arguments the
 * recording passed, in the
 * order they were used, so a retry fails again like it did), a merged tool
 * from its sources' recorded results, and anything else by a stand-in model,
 * counted per run. Both sides run with the same model and the same rules, so
 * the replay's own drift cancels in the difference; how often the side without
 * the fix took the recorded path is reported as the replay's fidelity.
 *
 * RC-76: the side without the fix is the baseline, so it must take the
 * recorded path (a call the conversation already answered before the run, a
 * re-read, doesn't count against it). When it doesn't, the run isn't scored
 * and the side with the fix isn't paid for. The side with the fix is scored on
 * its outcome, not on its path: a merge is held to doing the work the run did
 * (`paths.intended`, the recorded path with the merged tool in place of its
 * sources). Each side's path and how it stopped are kept, for the eval page.
 *
 * Nothing runs against the customer's agent or tools, and nothing textual from
 * the replay is kept: the result is tool names, outcomes and numbers. RC-288:
 * a caller that asks for `trace` also gets each call's source and reason, and
 * with `keepText` its args, its result and the side's transcript.
 */

const logger = getLogger("eval-gate/replay");
/** The tool stand-in's own instructions, on top of what it is given, for its estimate. */
const STAND_IN_PROMPT_TOKENS = 500;

/* - The scenario ------------------------------------------------------------- */

export {
  looksFailed,
  type RecordedCall,
  type Recording,
  readRecording,
  recordedScenario,
  type ScenarioBuilder,
  type ScenarioRequest,
  toReplayMessages,
} from "./scenario";

/**
 * An argument value only the conversation could have given the model: a
 * reference, an id, a code (letters and digits, no spaces). Dates and numbers
 * aren't: the model works those out from words.
 */
const IDENTIFIER = /^(?=.*\d)(?=.*[a-z])[\w./:#-]{3,}$/i;

function identifiersIn(value: unknown): string[] {
  if (typeof value === "string") return IDENTIFIER.test(value.trim()) ? [value.trim()] : [];
  if (Array.isArray(value)) return value.flatMap(identifiersIn);
  if (value && typeof value === "object")
    return Object.values(value as Record<string, unknown>).flatMap(identifiersIn);
  return [];
}

/**
 * The identifiers the run's first recorded call passes that nothing the model
 * was given contains (RC-69). The replay starts at that call with the same
 * input, so a value the input never shows (a booking reference the agent read
 * from somewhere the recording doesn't keep) can't come back: the model asks
 * for it instead, and no tool path can be compared. Empty when the call is
 * grounded or takes no such value.
 */
export function ungroundedArgs(recording: Recording): string[] {
  const first = recording.calls[0];
  if (!first) return [];
  const seen = [
    recording.system ?? "",
    ...recording.history.map((message) =>
      message.role === "tool"
        ? message.content
        : message.role === "user"
          ? message.text
          : `${message.text} ${JSON.stringify(message.calls.map((call) => call.args))}`,
    ),
  ]
    .join("\n")
    .toLowerCase();
  return identifiersIn(first.args).filter((value) => !seen.includes(value.toLowerCase()));
}

/* - Applying the fix to the model's input ------------------------------------ */

export interface ReplayInput {
  system: string | undefined;
  tools: (ToolDef & { replaces?: string[] })[];
  /** Tools whose failures come back as a clear failure. */
  failClearly: ReadonlySet<string>;
  /** Crafted tools that stand in for others: their calls are answered from the sources' results. */
  merged: ReadonlyMap<string, string[]>;
  /** Tools the fix adds that do not exist yet. */
  added?: ReadonlySet<string>;
  /** Whether the fix changed anything this run's model sees. */
  touched: boolean;
  /** RC-295: fixed answers, checked before the recording. */
  mocks?: readonly ToolMock[];
  /** RC-654: steps the side plays before it asks the agent (see `ReplayExtras.opening`). */
  opening?: readonly ReplayTranscriptStep[];
}

/**
 * RC-295: a fixed answer an eval sets for a tool. It answers every call of
 * `tool` that passes the `when` arguments (all calls without one), before the
 * recording, and is never used up.
 */
export interface ToolMock {
  tool: string;
  when?: Record<string, unknown>;
  content: string;
  isError: boolean;
  /** Why the author fixed it, shown with the answer. */
  why?: string;
}

/**
 * RC-295: what an eval adds to a replay: earlier messages given as history
 * (not scored), and fixed answers. RC-296: `after` is the conversation after
 * the recorded ask (earlier turns of this replay and the next message), so a
 * caller replays one turn at a time; `conversation` returns what the replay
 * added, for the next turn.
 */
export interface ReplayExtras {
  history?: readonly ReplayMessage[];
  mocks?: readonly ToolMock[];
  after?: readonly ReplayMessage[];
  conversation?: boolean;
  /**
   * RC-654: steps the run starts with, after the ask: agent replies and tool
   * answers a person kept or wrote. They go into the conversation and the
   * transcript as they are. The calls of the last reply that have no answer
   * are answered as any call is, then the agent goes on. A last reply with no
   * calls ends the turn.
   */
  opening?: readonly ReplayTranscriptStep[];
  /** ADR-0039: the system prompt that a harness candidate changes. */
  prompt?: PromptVariant;
  /** ADR-0039: return the replay's `ReplayFacts` (the model, the path, the stand-ins). */
  facts?: boolean;
}

/** ADR-0039: another system prompt for the agent. Null: that part stays as recorded. */
export interface PromptVariant {
  /** The whole system prompt, in place of the recorded one. */
  text: string | null;
  /** A section after the prompt: a playbook. */
  append: string | null;
}

function systemOf(recorded: string | undefined, prompt: PromptVariant | null): string | undefined {
  const text = prompt?.text ?? recorded;
  if (!prompt?.append) return text;
  return text?.trim() ? `${text.trimEnd()}\n\n${prompt.append}` : prompt.append;
}

const FAILS_CLEARLY = " When it fails, it says why and whether trying again can help.";

/**
 * The model's input with the fix applied; `change` null gives the control (the recording as it was).
 * `prompt` changes the system prompt first.
 */
export function replayInput(
  recording: Recording,
  change: FixChange | null,
  toolDefs: ReadonlyMap<string, ToolDef>,
  prompt: PromptVariant | null = null,
): ReplayInput {
  const tools: (ToolDef & { replaces?: string[] })[] = recording.tools.map((tool) => ({ ...tool }));
  const replay = change?.replay;
  let system = systemOf(recording.system, prompt);
  let touched = system !== recording.system;
  if (!replay) return { system, tools, failClearly: new Set(), merged: new Map(), touched };
  const merged = new Map<string, string[]>();
  const added = new Set<string>();
  const index = () => new Map(tools.map((tool, i) => [tool.name, i]));
  for (const crafted of replay.tools) {
    const at = index();
    if (crafted.replaces.length === 0) {
      const i = at.get(crafted.name);
      if (i === undefined && crafted.added) {
        tools.push({
          name: crafted.name,
          description: crafted.description,
          parameters: crafted.parameters,
        });
        added.add(crafted.name);
        touched = true;
      }
      if (i === undefined) continue;
      tools[i] = {
        name: crafted.name,
        description: crafted.description,
        parameters: crafted.parameters,
      };
      touched = true;
      continue;
    }
    const sources = crafted.replaces.filter((name) => at.has(name));
    if (sources.length === 0) continue;
    for (const name of sources) tools.splice(index().get(name)!, 1);
    tools.push(withReplaces(crafted));
    merged.set(crafted.name, crafted.replaces);
    touched = true;
  }
  const failClearly = new Set(
    replay.failClearly.filter(
      (name) =>
        tools.some((tool) => tool.name === name) ||
        recording.calls.some((call) => call.name === name),
    ),
  );
  for (const tool of tools)
    if (failClearly.has(tool.name)) tool.description = `${tool.description}${FAILS_CLEARLY}`;
  if (failClearly.size > 0) touched = true;
  const pre = replay.prerequisite;
  if (pre && !replay.tools.some((tool) => tool.replaces.includes(pre.tool))) {
    const tool = tools.find((item) => item.name === pre.tool);
    if (tool) {
      tool.description = `${tool.description} Run ${pre.before} first, and use what it returns.`;
      touched = true;
    }
  }
  if (replay.skill && replay.skill.steps.length > 0) {
    system = `${system ? `${system}\n\n` : ""}Skill "${replay.skill.name}": for requests like this one, run these steps in order: ${replay.skill.steps.join(", then ")}.`;
    for (const step of replay.skill.steps) {
      if (tools.some((tool) => tool.name === step)) continue;
      const def = toolDefs.get(step);
      if (def) tools.push({ ...def });
    }
    touched = true;
  }
  return { system, tools, failClearly, merged, ...(added.size > 0 ? { added } : {}), touched };
}

function withReplaces(crafted: CraftedToolDef): ToolDef & { replaces: string[] } {
  return {
    name: crafted.name,
    description: crafted.description,
    parameters: crafted.parameters,
    replaces: crafted.replaces,
  };
}

/** A failure that passes on its own (a timeout, a rate limit, a service that is briefly down). */
const TRANSIENT =
  /time ?out|timed out|temporar|rate.?limit|too many requests|unavailable|try again later|\b(429|502|503|504)\b/i;

/**
 * A failure as a tool that fails clearly returns it: why, and whether trying
 * again can help (yes for a transient failure, no otherwise).
 */
export function clearFailure(name: string, content: string): string {
  let reason = content.trim();
  try {
    const value = JSON.parse(content) as Record<string, unknown>;
    if (value && typeof value === "object" && "error" in value)
      reason = typeof value.error === "string" ? value.error : JSON.stringify(value.error);
  } catch {
    // Not JSON: the text is the reason.
  }
  const retryable = TRANSIENT.test(reason);
  return JSON.stringify({
    error: reason,
    tool: name,
    retryable,
    message: retryable
      ? `${name} failed: ${reason}. This is temporary: trying once more can help.`
      : `${name} failed: ${reason}. Retrying won't help with the same input: tell the user what happened, or try another way.`,
  });
}

/* - Answering the model's calls ---------------------------------------------- */

function canonical(value: unknown): unknown {
  if (typeof value === "string") return value.trim().toLowerCase();
  if (typeof value === "number" || typeof value === "boolean") return String(value).toLowerCase();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== null && item !== undefined && item !== "")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value ?? null;
}

/** Every argument a merged call shares with a source's recorded call has the recorded value (`sameValue`). */
function agrees(args: Record<string, unknown>, recorded: Record<string, unknown>): boolean {
  const call = canonical(args) as Record<string, unknown>;
  const source = canonical(recorded) as Record<string, unknown>;
  return Object.keys(call).every((key) => !(key in source) || sameValue(source[key], call[key]));
}

/**
 * RC-76: two canonical argument values ask for the same thing. Equal, or both
 * words with no digit where one holds the other (a place or a name written
 * another way: "tokyo" and "tokyo (hnd)"). A value with a digit (an id, a
 * date, a number, a seat) must be equal.
 */
function sameValue(recorded: unknown, given: unknown): boolean {
  if (JSON.stringify(recorded) === JSON.stringify(given)) return true;
  if (
    typeof recorded !== "string" ||
    typeof given !== "string" ||
    /\d/.test(recorded) ||
    /\d/.test(given)
  )
    return false;
  return (
    recorded.length > 0 &&
    given.length > 0 &&
    (recorded.includes(given) || given.includes(recorded))
  );
}

/**
 * RC-76: a recorded call's result answers a replayed call of the same tool
 * that passes every argument the recording passed, with the same value, and
 * maybe optional ones the recording left out (a lookup by reference that adds
 * the traveler's last name is the same lookup).
 */
export function answers(
  recorded: Pick<ReplayCall, "name" | "args">,
  call: Pick<ReplayCall, "name" | "args">,
): boolean {
  if (recorded.name !== call.name) return false;
  const given = canonical(call.args) as Record<string, unknown>;
  const wanted = canonical(recorded.args) as Record<string, unknown>;
  return Object.keys(wanted).every((key) => key in given && sameValue(wanted[key], given[key]));
}

/** Two calls match when they name the same tool with the same arguments (case, spacing, key order and empty fields aside). */
export function sameCall(
  a: Pick<ReplayCall, "name" | "args">,
  b: Pick<ReplayCall, "name" | "args">,
): boolean {
  return (
    a.name === b.name && JSON.stringify(canonical(a.args)) === JSON.stringify(canonical(b.args))
  );
}

/** `earlier`: a call the conversation already made before the run, answered as it was then (a re-read). */
type Answer = {
  content: string;
  isError: boolean;
  source: ToolAnswerSource;
  reason: ToolAnswerReason;
  why?: string;
};

class BudgetSpent extends Error {
  constructor() {
    super("replay budget spent");
    this.name = "BudgetSpent";
  }
}

export interface ReplayDeps {
  models: EvalModels;
  spend: SpendMeter;
  maxSteps: number;
  /** Tool definitions seen in the project, for a skill's steps the run was never offered. */
  toolDefs: ReadonlyMap<string, ToolDef>;
  /** A tool that does not exist yet: how a run of it is read, in place of the recorded path. */
  newTool?: NewToolReplay;
  /**
   * Shared by every run of one simulation: once the key is refused, the rest
   * stop without calling. `notEnabled`: models not enabled on Bedrock, whose
   * runs stop without calling while runs on other models go on.
   */
  halt?: { reason: string | null; notEnabled?: Set<string> };
  /** What a run says when the meter refuses a call (the organization's daily budget, when that is what bounds it). */
  budgetNote?: string;
  /** RC-288: return each side's trace. Text (args, results, transcript) only with `keepText`. Absent: today's output. */
  trace?: { keepText: boolean };
  /** RC-482: the project's price book for the side's cost (the customer's model). Absent: the current built-in prices. The meter's budget never reads it. */
  prices?: PriceBook;
  /** RC-607: builds what the replay's model sees. Absent: the recorded scenario (`recordedScenario`). */
  scenario?: ScenarioBuilder;
}

/**
 * The replay of a tool to build. The run is read by how it ends, not by the path it takes: an ask
 * must be refused again without the tool, a control must be answered. The agent may look things up
 * or ask the person first, so both are played.
 */
export interface NewToolReplay {
  /** The run is one of the refused asks; false for a completed one (a control). */
  ask: boolean;
  /** Whether a reply only says the agent cannot do it. */
  refusal: (reply: string) => boolean;
  /** Answers the agent's questions on an ask; absent or null, the first question ends the side. */
  person?: { model: PersonModel; description: string; replies: number } | null;
  /** What the project's other runs recorded: a lookup gets the real answer, or its real shape. */
  library?: readonly RecordedCall[];
}

/**
 * The agent says in its first sentences that it has no way to do the ask. Wider than the rule that
 * fails a real task (`opensWithRefusal`), on purpose: the run it is read on is already known to be
 * refused, so a reading too many costs a replay, never a good task.
 */
const NO_WAY =
  /\bI(?:'m| am)? (?:do not|don't|cannot|can't|can not|unable|not able|currently (?:do not|don't|cannot|can't))(?: (?:directly|currently|actually))?(?: have| to|\b)/i;
const OPENING_SENTENCES = 2;
export function saysItCannot(reply: string): boolean {
  const opening = reply
    .replace(/[\u2018\u2019]/g, "'")
    .split(/(?<=[.!?])\s+/)
    .slice(0, OPENING_SENTENCES)
    .join(" ");
  // "I don't know which project" is a question, not a refusal.
  return NO_WAY.test(opening.replace(/\bI (?:do not|don't) (?:know|see|need|want)\b/gi, ""));
}

/** The person model's own instructions, on top of the conversation, for its estimate. */
const PERSON_PROMPT_TOKENS = 500;

interface SideRun {
  /** A reply of this side only said that it cannot do it (`ReplayDeps.newTool`). */
  refused: boolean;
  calls: string[];
  /** The calls that weren't re-reads of a call answered before the run: what is held to the recorded path. */
  fresh: string[];
  /** Calls to a merged tool the recording couldn't answer (a stand-in did): work the replay can't vouch for. */
  unverified: number;
  outcomes: ("ok" | "error")[];
  answered: boolean;
  steps: number;
  standIns: number;
  capped: boolean;
  costUsd: number | null;
  latencyMs: number;
  /** The model that answered last (a retired one falls back mid-run). */
  model: string | null;
  trace?: SideTrace;
  /** The conversation the side ended with: the history, then what it added. */
  messages: ReplayMessage[];
}

async function answerCall(
  call: ReplayCall,
  pool: RecordedCall[],
  input: ReplayInput,
  recording: Recording,
  deps: ReplayDeps,
): Promise<Answer> {
  const mock = input.mocks?.find((item) =>
    answers({ name: item.tool, args: item.when ?? {} }, call),
  );
  if (mock)
    return {
      content: mock.content,
      isError: mock.isError,
      source: "mock",
      reason: "fixed_answer",
      ...(mock.why ? { why: mock.why } : {}),
    };
  const match = pool.find((recorded) => answers(recorded, call));
  if (match) {
    pool.splice(pool.indexOf(match), 1);
    return {
      content: match.result,
      isError: match.isError,
      source: "recorded",
      reason: "matched_recording",
    };
  }
  const missing = missingArgs(call, input);
  if (missing.length > 0)
    return {
      content: JSON.stringify({ error: `missing required: ${missing.join(", ")}` }),
      isError: true,
      source: "stand-in",
      reason: "no_stand_in",
    };
  const library = deps.newTool?.library ?? [];
  const known = library.find((recorded) => answers(recorded, call));
  if (known)
    return {
      content: known.result,
      isError: known.isError,
      source: "recorded",
      reason: "matched_recording",
    };
  const sources = input.merged.get(call.name);
  if (sources) {
    const parts: Record<string, unknown> = {};
    let failed = false;
    const found = sources.flatMap((source) =>
      pool.filter((item) => item.name === source).slice(0, 1),
    );
    // RC-76: only a call that asks for what the recording did gets its results (a seat the map never offered goes to the stand-in).
    for (const recorded of found.every((item) => agrees(call.args, item.args)) ? found : []) {
      const source = recorded.name;
      pool.splice(pool.indexOf(recorded), 1);
      failed ||= recorded.isError;
      try {
        parts[source] = JSON.parse(recorded.result);
      } catch {
        parts[source] = recorded.result;
      }
    }
    if (Object.keys(parts).length > 0)
      return {
        content: JSON.stringify(failed ? { error: "a step failed", steps: parts } : parts),
        isError: failed,
        source: "composed",
        reason: "merged_from_sources",
      };
  }
  const reread = recording.earlier.find((earlier) => answers(earlier, call));
  if (reread)
    return {
      content: reread.result,
      isError: reread.isError,
      source: "earlier",
      reason: "answered_before_run",
    };
  const tool = deps.models.tool;
  if (!tool)
    return {
      content: JSON.stringify({ error: "no recorded result for this call" }),
      isError: true,
      source: "stand-in",
      reason: "no_stand_in",
    };
  const def = input.tools.find((item) => item.name === call.name) ?? null;
  const examples = [...recording.calls, ...library]
    .filter((recorded) => recorded.name === call.name)
    .map((recorded) => recorded.result);
  // Room for the worst case first: other runs are calling at the same time.
  const hold = await deps.spend.reserve(tool.model, {
    inputTokens:
      STAND_IN_PROMPT_TOKENS + estimateTokens(def, call.args, examples, recording.context ?? null),
    outputTokens: SMALL_MAX_TOKENS,
  });
  if (!hold) {
    recordBudgetRefusal(tool, "eval_gate_stand_in");
    throw new BudgetSpent();
  }
  let answer: Awaited<ReturnType<ToolStandIn["answer"]>>;
  try {
    answer = await tool.answer({
      tool: def,
      name: call.name,
      args: call.args,
      examples,
      ...(recording.context ? { context: recording.context } : {}),
    });
  } catch (err) {
    deps.spend.release(hold);
    throw err;
  }
  deps.spend.settle(hold, tool.model, answer.usage);
  return {
    content: answer.content,
    isError: answer.isError,
    source: "stand-in",
    reason: "stand_in_model",
  };
}

/** The required arguments a call to a tool that does not exist yet leaves out: the real one would refuse it. */
function missingArgs(call: ReplayCall, input: ReplayInput): string[] {
  if (!input.added?.has(call.name)) return [];
  const required = input.tools.find((tool) => tool.name === call.name)?.parameters.required;
  return (Array.isArray(required) ? required : []).filter((key): key is string => {
    if (typeof key !== "string") return false;
    const value = call.args[key];
    return value === undefined || value === null || value === "";
  });
}

const ranNewTool = (side: SideRun, input: ReplayInput): boolean =>
  side.calls.some((name, at) => input.added?.has(name) && side.outcomes[at] === "ok");

/** The agent waits for the person: a question, or a list of what it needs. */
const ASKS =
  /\?|\b(?:could|can|would) you\b|\bplease (?:provide|share|confirm|tell|give)\b|\blet me know\b|\bI(?:'ll)? need\b/i;

/** The person's answer to the agent's question; null when nobody answers it. */
async function personAnswers(
  text: string,
  replied: number,
  side: SideRun,
  input: ReplayInput,
  deps: ReplayDeps,
): Promise<string | null> {
  const person = deps.newTool?.ask ? deps.newTool.person : null;
  if (!person || replied >= person.replies || side.refused || !ASKS.test(text)) return null;
  // The tool ran: a closing "anything else?" is the end.
  if (ranNewTool(side, input)) return null;
  const hold = await deps.spend.reserve(person.model.model, {
    inputTokens: PERSON_PROMPT_TOKENS + estimateTokens(person.description, side.messages),
    outputTokens: SMALL_MAX_TOKENS,
  });
  if (!hold) {
    recordBudgetRefusal(person.model, "eval_gate_stand_in");
    throw new BudgetSpent();
  }
  try {
    const reply = await person.model.write({
      description: person.description,
      messages: side.messages,
    });
    deps.spend.settle(hold, person.model.model, reply.usage);
    return reply.text.trim() || null;
  } catch (err) {
    deps.spend.release(hold);
    throw err;
  }
}

/** One reply of the agent, held in the budget first, with its price on the customer's model. */
export async function nextReply(
  agent: AgentModel,
  recording: Pick<Recording, "model" | "inputTokens">,
  input: Pick<ReplayInput, "system" | "tools">,
  messages: ReplayMessage[],
  deps: Pick<ReplayDeps, "spend" | "prices">,
): Promise<{ reply: AgentReply; costUsd: number | null }> {
  // Room for the worst case first (the recorded prompt size or this one, whichever is larger, and a full answer): other runs are calling at the same time.
  const hold = await deps.spend.reserve(agent.model, {
    inputTokens: Math.max(
      recording.inputTokens,
      estimateTokens(input.system, input.tools, messages),
    ),
    outputTokens: agent.maxTokens ?? AGENT_MAX_TOKENS,
  });
  if (!hold) {
    recordBudgetRefusal(agent, "eval_gate_replay");
    throw new BudgetSpent();
  }
  let reply: AgentReply;
  try {
    reply = await agent.next({ system: input.system, tools: input.tools, messages });
  } catch (err) {
    deps.spend.release(hold);
    throw err;
  }
  deps.spend.settle(hold, reply.model, reply.usage);
  const priced =
    recording.model && priceFor(recording.model, deps.prices) ? recording.model : agent.model;
  const { inputTokens, outputTokens, cachedTokens } = reply.usage;
  const tokens = {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cached_tokens: cachedTokens,
  };
  return { reply, costUsd: costFor(priced, tokens, deps.prices) };
}

async function replaySide(
  agent: AgentModel,
  recording: Recording,
  input: ReplayInput,
  deps: ReplayDeps,
  onSide?: (side: SideRun) => void,
): Promise<SideRun> {
  const messages: ReplayMessage[] = [...recording.history];
  const pool = [...recording.calls];
  const side: SideRun = {
    refused: false,
    calls: [],
    fresh: [],
    unverified: 0,
    outcomes: [],
    answered: false,
    steps: 0,
    standIns: 0,
    capped: false,
    costUsd: 0,
    latencyMs: 0,
    model: null,
    messages,
  };
  const keepText = deps.trace?.keepText ?? false;
  if (deps.trace)
    side.trace = {
      toolsOffered: input.tools.map((tool) => tool.name),
      answers: [],
      ...(keepText ? { transcript: [] } : {}),
    };
  // The caller sees the side even when a later step throws or a check rejects it.
  onSide?.(side);
  const answerInSide = async (call: ReplayCall) => {
    const answer = await answerCall(call, pool, input, recording, deps);
    const content =
      answer.isError && input.failClearly.has(call.name)
        ? clearFailure(call.name, answer.content)
        : answer.content;
    if (answer.source === "stand-in") side.standIns += 1;
    if (answer.source === "stand-in" && input.merged.has(call.name)) side.unverified += 1;
    side.calls.push(call.name);
    if (answer.source !== "earlier") side.fresh.push(call.name);
    side.outcomes.push(answer.isError ? "error" : "ok");
    side.latencyMs += recording.toolMs;
    messages.push({ role: "tool", callId: call.id, content, isError: answer.isError });
    if (side.trace) {
      side.trace.answers.push({
        tool: call.name,
        source: answer.source,
        reason: answer.reason,
        ms: Math.round(recording.toolMs),
        ...(answer.why ? { why: answer.why } : {}),
        ...(keepText ? { args: call.args, result: content, isError: answer.isError } : {}),
      });
      side.trace.transcript?.push({
        role: "tool",
        tool: call.name,
        content,
        isError: answer.isError,
      });
    }
  };
  if (
    input.opening &&
    input.opening.length > 0 &&
    (await playOpening(input.opening, messages, side, keepText, answerInSide))
  ) {
    side.answered = true;
    return side;
  }
  let replied = 0;
  for (let step = 0; step < deps.maxSteps; step += 1) {
    const { reply, costUsd } = await nextReply(agent, recording, input, messages, deps);
    side.steps += 1;
    side.model = reply.model;
    side.costUsd = side.costUsd === null || costUsd === null ? null : side.costUsd + costUsd;
    side.latencyMs += reply.latencyMs;
    messages.push({
      role: "assistant",
      text: reply.text,
      calls: reply.calls,
      ...(reply.raw ? { raw: reply.raw } : {}),
    });
    side.trace?.transcript?.push({
      role: "assistant",
      text: reply.text,
      calls: reply.calls.map(({ name, args }) => ({ name, args })),
    });
    if (reply.calls.length === 0) {
      // With the new tool, "I can't look that up" is no end: the person can still answer.
      if (deps.newTool)
        side.refused =
          deps.newTool.refusal(reply.text) ||
          (deps.newTool.ask && !input.added && saysItCannot(reply.text));
      const said = await personAnswers(reply.text, replied, side, input, deps);
      if (said !== null) {
        replied += 1;
        messages.push({ role: "user", text: said });
        side.trace?.transcript?.push({ role: "assistant", text: `[person] ${said}`, calls: [] });
        continue;
      }
      side.answered = true;
      return side;
    }
    for (const call of reply.calls) await answerInSide(call);
  }
  side.capped = true;
  return side;
}

/**
 * RC-654: play the opening steps into the side: each reply and its answers as
 * they are (an answer counts as one from before the run), then the calls of
 * the last reply with no answer, answered as any call is. True when the last
 * reply makes no call: it ends the turn.
 */
async function playOpening(
  opening: readonly ReplayTranscriptStep[],
  messages: ReplayMessage[],
  side: SideRun,
  keepText: boolean,
  answer: (call: ReplayCall) => Promise<void>,
): Promise<boolean> {
  let pending: ReplayCall[] = [];
  for (const [index, step] of opening.entries()) {
    if (step.role === "assistant") {
      pending = step.calls.map((call, at) => ({
        id: `opening_${index}_${at}`,
        name: call.name,
        args: call.args,
      }));
      messages.push({ role: "assistant", text: step.text, calls: pending });
      side.trace?.transcript?.push({
        role: "assistant",
        text: step.text,
        calls: step.calls.map(({ name, args }) => ({ name, args })),
      });
      continue;
    }
    const call = pending.find((item) => item.name === step.tool) ?? pending[0];
    if (!call) continue;
    pending = pending.filter((item) => item !== call);
    side.calls.push(call.name);
    side.outcomes.push(step.isError ? "error" : "ok");
    messages.push({ role: "tool", callId: call.id, content: step.content, isError: step.isError });
    side.trace?.answers.push({
      tool: call.name,
      source: "earlier",
      reason: "answered_before_run",
      ms: 0,
      ...(keepText ? { args: call.args, result: step.content, isError: step.isError } : {}),
    });
    side.trace?.transcript?.push({
      role: "tool",
      tool: call.name,
      content: step.content,
      isError: step.isError,
    });
  }
  for (const call of pending) await answer(call);
  const last = opening.at(-1);
  return last?.role === "assistant" && last.calls.length === 0;
}

/** How a side ended. */
function stopOf(side: SideRun): ReplayStop {
  return side.capped ? "step-cap" : "answered";
}

/**
 * The recorded path as the fix would run it: each run of a merged tool's
 * sources in a row becomes one call to the merged tool (as the scripted
 * stand-in plays it). Other fixes leave the path as recorded.
 */
export function intendedPath(
  recorded: readonly string[],
  merged: ReadonlyMap<string, readonly string[]>,
): string[] {
  const out: string[] = [];
  for (let i = 0; i < recorded.length; ) {
    const name = recorded[i]!;
    const into = [...merged].find(([, sources]) => sources.includes(name));
    if (!into) {
      out.push(name);
      i += 1;
      continue;
    }
    out.push(into[0]);
    while (i < recorded.length && into[1].includes(recorded[i]!)) i += 1;
  }
  return out;
}

/** Whether `path` makes every call of `wanted`, in order (other calls between them allowed). */
function covers(path: readonly string[], wanted: readonly string[]): boolean {
  let next = 0;
  for (const name of path) if (next < wanted.length && name === wanted[next]) next += 1;
  return next === wanted.length;
}

/** `wanted`: the path a merge's side is held to; null when the fix merges nothing. */
function viewOf(side: SideRun, wanted: readonly string[] | null, newTool = false): RunView {
  return {
    ...(newTool ? { refused: side.refused } : {}),
    firstList: null,
    listKnown: false,
    searches: null,
    calls: side.calls,
    outcomes: side.outcomes,
    failed: side.outcomes.filter((outcome) => outcome === "error").length,
    // Stopped at the cap: it never answered.
    answered: side.capped ? false : side.answered,
    costUsd: side.costUsd,
    latencyMs: Math.round(side.latencyMs),
    // Work through a merged call only a stand-in answered (a guessed seat) is work the replay can't vouch for.
    ...(wanted
      ? {
          coversRecording: covers(side.calls, wanted) && side.unverified === 0,
          ...(side.unverified > 0 ? { workUnverified: true } : {}),
        }
      : {}),
  };
}

/** RC-288: each side's trace, only when `ReplayDeps.trace` was set. `after` is null when that side never ran. */
export interface ReplayTrace {
  before: SideTrace;
  after: SideTrace | null;
}

export type ReplayOutcome =
  | {
      ok: true;
      before: RunView;
      after: RunView;
      facts: ReplayFacts;
      note: string | null;
      trace?: ReplayTrace;
    }
  /**
   * `replayFailed`: replayed, and the side without the fix made no tool calls
   * where the run made some (RC-69) or took another path (RC-76); `facts` say
   * what it did.
   */
  | {
      ok: false;
      reason: string;
      notAffected?: boolean;
      replayFailed?: boolean;
      facts?: ReplayFacts;
      trace?: ReplayTrace;
    };

/** Replay one run with and without the fix. */
export async function replayRun(
  run: RunRecord,
  calls: readonly ModelCall[],
  change: FixChange,
  deps: ReplayDeps,
): Promise<ReplayOutcome> {
  const recording = buildScenario(deps, { run, calls });
  if (!recording) return { ok: false, reason: CANT_SIMULATE.noPrompts };
  if (!deps.models.agent) return { ok: false, reason: CANT_SIMULATE.noModel };
  if (deps.halt?.reason) return { ok: false, reason: deps.halt.reason };
  const control = replayInput(recording, null, deps.toolDefs);
  const fixed = replayInput(recording, change, deps.toolDefs);
  if (!fixed.touched)
    return {
      ok: false,
      reason: "Nothing the fix changes in what this run's model saw",
      notAffected: true,
    };
  // With a tool to build the agent may look an id up or ask for it, so a first call may differ.
  if (!deps.newTool && !recording.filled && ungroundedArgs(recording).length > 0)
    return { ok: false, reason: CANT_SIMULATE.ungrounded };
  const context = {
    recordedModel: recording.model,
    recorded: recording.calls.map(({ id, name, args }) => ({ id, name, args })),
  };
  const beforeAgent = deps.models.agent(context);
  const afterAgent = deps.models.agent(context);
  if (!beforeAgent || !afterAgent) return { ok: false, reason: CANT_SIMULATE.noModel };
  if (deps.halt?.notEnabled?.has(beforeAgent.model))
    return { ok: false, reason: notEnabledReason(beforeAgent.model) };
  const recordedPath = recording.calls.map((call) => call.name);
  // Only a merge changes the path the work takes; other fixes are read against the recorded one.
  const intended = fixed.merged.size > 0 ? intendedPath(recordedPath, fixed.merged) : null;
  const factsOf = (before: SideRun, after: SideRun | null): ReplayFacts => {
    const model = after?.model ?? before.model ?? beforeAgent.model;
    return {
      model,
      recordedModel: recording.model && recording.model !== model ? recording.model : null,
      steps: { before: before.steps, after: after?.steps ?? 0 },
      standIns: { before: before.standIns, after: after?.standIns ?? 0 },
      controlMatchesRecording: deps.newTool
        ? before.answered && before.refused === deps.newTool.ask
        : before.fresh.join(" ") === recordedPath.join(" "),
      paths: {
        recorded: recordedPath,
        before: before.calls,
        after: after?.calls ?? [],
        ...(intended ? { intended } : {}),
      },
      capped: before.capped || (after?.capped ?? false),
      stops: { before: stopOf(before), after: after ? stopOf(after) : "not-run" },
    };
  };
  const started: { before: SideRun | null; after: SideRun | null } = { before: null, after: null };
  // Absent unless the caller asked for a trace, so callers that don't get exactly the outcome they always did.
  const traced = <T extends ReplayOutcome>(outcome: T): T => {
    if (!deps.trace || !started.before?.trace) return outcome;
    return {
      ...outcome,
      trace: { before: started.before.trace, after: started.after?.trace ?? null },
    };
  };
  try {
    const before = await replaySide(beforeAgent, recording, control, deps, (side) => {
      started.before = side;
    });
    // The run used tools and the replay of it as it was didn't, or took another path: no baseline to read the fix against. The fix side isn't worth paying for.
    if (!deps.newTool && recording.calls.length > 0 && before.calls.length === 0)
      return traced({
        ok: false,
        reason: CANT_SIMULATE.noCalls,
        replayFailed: true,
        facts: factsOf(before, null),
      });
    const baseline = factsOf(before, null);
    if (!baseline.controlMatchesRecording)
      return traced({
        ok: false,
        reason: !deps.newTool
          ? CANT_SIMULATE.drifted
          : deps.newTool.ask
            ? CANT_SIMULATE.notRefused
            : CANT_SIMULATE.notAnswered,
        replayFailed: true,
        facts: baseline,
      });
    const after = await replaySide(afterAgent, recording, fixed, deps, (side) => {
      started.after = side;
    });
    const facts = factsOf(before, after);
    return traced({
      ok: true,
      before: viewOf(before, intended ? recordedPath : null, !!deps.newTool),
      after: viewOf(after, intended, !!deps.newTool),
      facts,
      note: replayNote(facts, beforeAgent.standIn),
    });
  } catch (err) {
    if (err instanceof BudgetSpent)
      return traced({ ok: false, reason: deps.budgetNote ?? CANT_SIMULATE.budget });
    if (err instanceof ModelNotEnabled)
      return traced({ ok: false, reason: notEnabledStop(err, run.turnId, deps) });
    if (err instanceof ModelRefused) {
      logger.error({ err, turn_id: run.turnId }, "fix eval replay model key refused");
      if (deps.halt) deps.halt.reason = CANT_SIMULATE.refused;
      return traced({ ok: false, reason: CANT_SIMULATE.refused });
    }
    logger.error({ err, turn_id: run.turnId }, "fix eval replay failed");
    return traced({ ok: false, reason: CANT_SIMULATE.failed });
  }
}

export type RecordedReplayOutcome =
  /** `messages`: what the replay added to the conversation, with `ReplayExtras.conversation` only. */
  | {
      ok: true;
      view: RunView;
      note: string | null;
      trace?: SideTrace;
      messages?: ReplayMessage[];
      /** With `ReplayExtras.facts` only. */
      facts?: ReplayFacts;
    }
  | { ok: false; reason: string; trace?: SideTrace };

/**
 * RC-289: replay a run as recorded, one side, no fix: the agent-wide eval
 * set's check that the agent still handles the ask. A path other than the
 * recorded one is a result here, not a failed replay. RC-295: `extras` adds
 * an eval's earlier messages before the recorded history and its fixed answers.
 * RC-293: with `change`, the same one-side replay with the fix applied (an eval
 * simulation's side with the fix, read against this function's side without it).
 */
export async function replayAsRecorded(
  run: RunRecord,
  calls: readonly ModelCall[],
  deps: ReplayDeps,
  extras: ReplayExtras = {},
  change: FixChange | null = null,
): Promise<RecordedReplayOutcome> {
  const recording = buildScenario(deps, {
    run,
    calls,
    history: extras.history,
    after: extras.after,
  });
  if (!recording) return { ok: false, reason: CANT_SIMULATE.noPrompts };
  if (!deps.models.agent) return { ok: false, reason: CANT_SIMULATE.noModel };
  if (deps.halt?.reason) return { ok: false, reason: deps.halt.reason };
  if (!recording.filled && ungroundedArgs(recording).length > 0)
    return { ok: false, reason: CANT_SIMULATE.ungrounded };
  const agent = deps.models.agent({
    recordedModel: recording.model,
    recorded: recording.calls.map(({ id, name, args }) => ({ id, name, args })),
  });
  if (!agent) return { ok: false, reason: CANT_SIMULATE.noModel };
  if (deps.halt?.notEnabled?.has(agent.model))
    return { ok: false, reason: notEnabledReason(agent.model) };
  let side: SideRun | null = null;
  const traced = <T extends RecordedReplayOutcome>(outcome: T): T =>
    deps.trace && side?.trace ? { ...outcome, trace: side.trace } : outcome;
  try {
    const input = {
      ...replayInput(recording, change, deps.toolDefs, extras.prompt),
      ...(extras.mocks?.length ? { mocks: extras.mocks } : {}),
      ...(extras.opening?.length ? { opening: extras.opening } : {}),
    };
    const done = await replaySide(agent, recording, input, deps, (started) => {
      side = started;
    });
    const added = extras.conversation
      ? { messages: done.messages.slice(recording.history.length) }
      : {};
    const model = done.model ?? agent.model;
    const facts: ReplayFacts = {
      model,
      recordedModel: recording.model && recording.model !== model ? recording.model : null,
      steps: { before: done.steps, after: 0 },
      standIns: { before: done.standIns, after: 0 },
      controlMatchesRecording:
        done.fresh.join(" ") === recording.calls.map((call) => call.name).join(" "),
      paths: { recorded: recording.calls.map((call) => call.name), before: done.calls, after: [] },
      capped: done.capped,
    };
    return traced({
      ok: true,
      view: viewOf(done, null),
      note: replayNote(facts, agent.standIn),
      ...added,
      ...(extras.facts ? { facts } : {}),
    });
  } catch (err) {
    return traced({ ok: false, reason: stopReason(err, run.turnId, deps) });
  }
}

/** Why a one-side replay stopped. A refused key stops the runs after it too. */
export function stopReason(
  err: unknown,
  turnId: string,
  deps: Pick<ReplayDeps, "budgetNote" | "halt">,
): string {
  if (err instanceof BudgetSpent) return deps.budgetNote ?? CANT_SIMULATE.budget;
  if (err instanceof ModelNotEnabled) return notEnabledStop(err, turnId, deps);
  if (err instanceof ModelRefused) {
    logger.error({ err, turn_id: turnId }, "eval replay model key refused");
    if (deps.halt) deps.halt.reason = CANT_SIMULATE.refused;
    return CANT_SIMULATE.refused;
  }
  logger.error({ err, turn_id: turnId }, "eval replay failed");
  return CANT_SIMULATE.failed;
}

/** RC-607: the one place a replay's scenario is built. */
function buildScenario(deps: ReplayDeps, request: ScenarioRequest): Recording | null {
  return (deps.scenario ?? recordedScenario)(request);
}

/** A model not enabled on Bedrock: log it, stop later runs on that model only, and say which model. */
function notEnabledStop(
  err: ModelNotEnabled,
  turnId: string,
  deps: Pick<ReplayDeps, "halt">,
): string {
  logger.error(
    { model: err.model, bedrock_profile: err.bedrockProfile, turn_id: turnId },
    "bedrock model not enabled",
  );
  if (deps.halt) (deps.halt.notEnabled ??= new Set()).add(err.model);
  return notEnabledReason(err.model);
}

/** What the replay had to stand in for, in plain words; null when it stood in for nothing. */
export function replayNote(facts: ReplayFacts, standInModel: boolean): string | null {
  const parts: string[] = [];
  if (standInModel) parts.push("a scripted stand-in played the model (local)");
  else if (facts.recordedModel) parts.push(`${facts.model} stood in for ${facts.recordedModel}`);
  const standIns = facts.standIns.before + facts.standIns.after;
  if (standIns > 0)
    parts.push(`${standIns} tool ${standIns === 1 ? "result" : "results"} from a stand-in`);
  if (facts.capped) parts.push("stopped at the step cap");
  return parts.length > 0 ? `${parts.join("; ")}.`.replace(/^./, (c) => c.toUpperCase()) : null;
}
