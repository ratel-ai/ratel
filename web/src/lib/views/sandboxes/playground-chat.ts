/**
 * The Playground as a conversation: what a turn sends, what the next turn remembers, and how two
 * lanes of the same turn differ. Pure: the client imports it.
 */
import { type CaseContent, type EarlierTurn, runInputOf } from "@/lib/views/evals/domain/case";
import type { RunRow } from "./page-model";
import type { Parsed } from "./run-form";

/** The fields of an object input that the composer fills with what the member typed. */
const TEXT_FIELDS = ["message", "prompt", "query", "question", "input", "text"] as const;

/**
 * What the composer edits, by the input example of a version: the whole input as text, one text
 * field of an object, or the whole input as JSON.
 */
export type ComposerKind =
  | { kind: "text" }
  | { kind: "field"; field: (typeof TEXT_FIELDS)[number] }
  | { kind: "json" };

/** One turn of a lane: what the member sent, and the run that answered it. */
export type TurnRun = { text: string; run: RunRow };

export function composerKindOf(example: unknown): ComposerKind {
  if (example === null || example === undefined || typeof example === "string") {
    return { kind: "text" };
  }
  if (typeof example === "object" && !Array.isArray(example)) {
    const record = example as Record<string, unknown>;
    const field = TEXT_FIELDS.find((name) => typeof record[name] === "string");
    if (field) return { kind: "field", field };
  }
  return { kind: "json" };
}

/**
 * The input of a turn: the text in the shape of the example, with the earlier turns of the lane
 * as `messages` (`runInputOf`, as an eval case sends them).
 */
export function turnInputOf(
  example: unknown,
  text: string,
  earlier: readonly EarlierTurn[],
): Parsed<unknown> {
  const composer = composerKindOf(example);
  let input: unknown;
  if (composer.kind === "text") input = text;
  else if (composer.kind === "field")
    input = { ...(example as Record<string, unknown>), [composer.field]: text };
  else {
    try {
      input = JSON.parse(text);
    } catch {
      return { ok: false, error: "The input must be JSON." };
    }
  }
  return {
    ok: true,
    value: runInputOf({ input: input as CaseContent["input"], earlierTurns: [...earlier] }),
  };
}

/** The answer of a run as the conversation shows and remembers it. Null: no answer (yet). */
export function replyTextOf(run: RunRow): string | null {
  const result = run.result;
  if (run.status !== "completed" || !result || result.error) return null;
  const { output } = result;
  if (output === undefined || output === null) return null;
  return typeof output === "string" ? output : JSON.stringify(output, null, 2);
}

/** The text fields of an object output that a chat shows as the answer. */
const REPLY_FIELDS = ["reply", "answer", "output", "text", "message", "content", "response"];
const IMAGE_URL = /^https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif|svg)(?:\?\S*)?$/i;
const MAX_IMAGES = 8;

/**
 * An output as a chat shows it: its text (the output itself, or the text field of an object),
 * the links of its images, and whether the raw output says more than that.
 */
export function replyViewOf(output: unknown): {
  text: string | null;
  images: string[];
  raw: boolean;
} {
  if (typeof output === "string") return { text: output, images: [], raw: false };
  const record =
    output !== null && typeof output === "object" && !Array.isArray(output)
      ? (output as Record<string, unknown>)
      : null;
  const field = record ? REPLY_FIELDS.find((name) => typeof record[name] === "string") : undefined;
  const images: string[] = [];
  const visit = (value: unknown, depth: number) => {
    if (images.length >= MAX_IMAGES || depth > 4) return;
    if (typeof value === "string") {
      if (IMAGE_URL.test(value) && !images.includes(value)) images.push(value);
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
    } else if (value !== null && typeof value === "object") {
      for (const item of Object.values(value)) visit(item, depth + 1);
    }
  };
  visit(output, 0);
  return {
    text: record && field ? (record[field] as string) : null,
    images,
    raw: output !== null && output !== undefined,
  };
}

/** The earlier turns that the next turn of a lane sends: each answered turn, then its answer. */
export function earlierTurnsOf(turns: readonly TurnRun[]): EarlierTurn[] {
  return turns.flatMap(({ text, run }) => {
    const reply = replyTextOf(run);
    return reply === null
      ? []
      : [
          { role: "user" as const, text },
          { role: "assistant" as const, text: reply },
        ];
  });
}

export type MetricDiff = {
  label: string;
  a: number | null;
  b: number | null;
  unit: "ms" | "usd" | "count";
  /** Which way is better, when one is. */
  better: "lower" | null;
};

/** A tool call of the aligned sequence: in both runs, or only in one. */
export type ToolStep = { name: string; in: "both" | "a" | "b" };

export type TurnDiff = { metrics: MetricDiff[]; tools: ToolStep[]; sameOutput: boolean };

/** How the run of lane B differs from the run of lane A for the same turn. */
export function turnDiff(a: RunRow, b: RunRow): TurnDiff {
  const usageA = a.result?.usage;
  const usageB = b.result?.usage;
  const metric = (
    label: string,
    pick: (usage: NonNullable<typeof usageA>) => number | undefined,
    unit: MetricDiff["unit"],
  ): MetricDiff => ({
    label,
    a: usageA ? (pick(usageA) ?? null) : null,
    b: usageB ? (pick(usageB) ?? null) : null,
    unit,
    better: "lower",
  });
  const toolsA = a.result?.toolCalls.map((call) => call.name) ?? [];
  const toolsB = b.result?.toolCalls.map((call) => call.name) ?? [];
  const replyA = replyTextOf(a);
  return {
    metrics: [
      metric("Duration", (usage) => usage.durationMs, "ms"),
      metric("Cost", (usage) => usage.costUsd, "usd"),
      metric("Tokens in", (usage) => usage.inputTokens, "count"),
      metric("Tokens out", (usage) => usage.outputTokens, "count"),
      {
        label: "Tool calls",
        a: a.result ? toolsA.length : null,
        b: b.result ? toolsB.length : null,
        unit: "count",
        better: null,
      },
    ],
    tools: alignTools(toolsA, toolsB),
    sameOutput: replyA !== null && replyA === replyTextOf(b),
  };
}

/** The trace comparison of the two runs of a turn. Null without two different traces. */
export function traceCompareHref(projectId: string, a: RunRow, b: RunRow): string | null {
  if (!a.traceId || !b.traceId || a.traceId === b.traceId) return null;
  const query = new URLSearchParams({ a: a.traceId, b: b.traceId });
  return `/project/${projectId}/traces/compare?${query}`;
}

/** The two sequences of tool names aligned on their longest common subsequence. */
function alignTools(a: readonly string[], b: readonly string[]): ToolStep[] {
  const lengths = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i][j] =
        a[i] === b[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const steps: ToolStep[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      steps.push({ name: a[i], in: "both" });
      i++;
      j++;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      steps.push({ name: a[i++], in: "a" });
    } else {
      steps.push({ name: b[j++], in: "b" });
    }
  }
  for (; i < a.length; i++) steps.push({ name: a[i], in: "a" });
  for (; j < b.length; j++) steps.push({ name: b[j], in: "b" });
  return steps;
}

/**
 * The prompt that a member gives their coding agent to declare params for a sandbox that has none,
 * so the Playground can run its versions with other settings.
 */
export function paramsPrompt(sandbox: string): string {
  const name = `\`${sandbox.replaceAll("`", "")}\``;
  return [
    `This prompt comes from Ratel. The agent of this repository is the Ratel sandbox ${name}. I want to run it from the Ratel Playground with other settings, such as another model or a prompt variant, and compare the answers side by side, without a new push for each change. For that, the agent needs run params.`,
    "",
    "## Ask me first",
    "",
    `Find the \`ratel.yaml\` whose \`name\` is ${name}, and the code of the agent it runs. List the settings that the code hardcodes and that are worth changing per run: the model, the temperature, the system prompt or a variant of it, a limit such as the number of steps or results. Show me that list with the current value of each one, and ask me which ones to make params, and for a choice, which options. Change nothing until I answer.`,
    "",
    "## How params work",
    "",
    "- `ratel.yaml` declares each param under `params`: a `type` (`string`, `number`, `boolean` or `enum`), a `default`, a `description` that the Playground shows next to its field, and `options` for an enum:",
    "",
    "```yaml",
    "params:",
    "  model:",
    "    type: enum",
    "    options: [small, large]",
    "    default: small",
    "    description: The model that answers.",
    "```",
    "",
    "- Each run carries every declared param in the `params` object of the run request, with its default when the run sets none: the JSON body of POST /ratel/run in http mode, the request file in command mode. With a Ratel adapter, read them where the adapter hands the run to your code: its README says where.",
    "- The default is what the agent does today, so a run that sets no param answers as before.",
    "",
    "## Then",
    "",
    "1. Declare the params I chose in `ratel.yaml`.",
    "2. Make the code read each one from the run's `params` instead of its hardcoded value, and keep that value outside Ratel. Check a value before you use it: a number within its range, an enum one of its options.",
    "3. Check it with `npx @ratel-ai/cli doctor`, and fix what it reports.",
    "4. Push a new version with `npx @ratel-ai/cli push`.",
    "",
    "## Done when",
    "",
    `- The push ends with a ready version, and the Configuration page of ${name} on Ratel lists the params.`,
    "- Tell me each param, its default, and the file and line where the agent reads it.",
  ].join("\n");
}
