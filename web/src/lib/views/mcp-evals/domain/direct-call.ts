import { z } from "zod";
import type { RunResponse } from "../../sandboxes/domain/contract";
import type { ServerTool, ToolAnswer } from "../server/client";

/** A row of an eval of direct calls: one tool and its arguments. */
export const directCallSchema = z.strictObject({
  tool: z.string().min(1).max(200),
  arguments: z.record(z.string(), z.unknown()).default({}),
});
export type DirectCall = z.output<typeof directCallSchema>;

/** The names that a trial can keep (`contract.ts`). */
const KEPT_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
/** The most text of an answer that a trial keeps, in the output and in the call. */
const MAX_TEXT_CHARS = 200_000;
const MAX_STRUCTURED_CHARS = 200_000;

/**
 * Why Ratel does not run a tool, or null. A tool that does not say `readOnlyHint: true` can write,
 * so it runs only when a person said that the data of the profile is disposable.
 */
export function toolRefusal(tool: ServerTool, disposableData: boolean): string | null {
  if (!KEPT_NAME.test(tool.name)) return `Ratel cannot run a tool with the name ${tool.name}.`;
  if (tool.readOnly || disposableData) return null;
  return `The tool ${tool.name} does not say readOnlyHint: true, so it can write. It runs only when the eval profile says that its data is disposable.`;
}

/** The answer of a trial of a direct call: what the checks on `output.*` read. */
export function directCallResponse(call: DirectCall, answer: ToolAnswer): RunResponse {
  const kept = keptAnswer(answer);
  return {
    output: {
      isError: kept.isError,
      text: kept.text,
      structured: kept.structured,
      error: kept.error,
    },
    toolCalls: [toolCallOf(call.tool, call.arguments, kept)],
  };
}

/** A call of a tool as a trial keeps it. */
export function toolCallOf(
  name: string,
  args: Record<string, unknown>,
  answer: ToolAnswer,
): NonNullable<RunResponse["toolCalls"]>[number] {
  const { isError, text, structured, error } = keptAnswer(answer);
  const base = { name, args, mode: "live" as const };
  if (isError) {
    // On one line: the judge reads it next to labels that text of the server must not imitate.
    const message =
      (error ?? text).replace(/\s+/g, " ").slice(0, 4_000) || "The tool answered with an error.";
    return { ...base, error: { code: "tool_error", message } };
  }
  // As JSON, so a line break in the text stays inside its string where the judge reads it.
  return { ...base, result: structured ?? { text } };
}

function keptAnswer(answer: ToolAnswer): ToolAnswer {
  const structured = answer.structured ?? null;
  const large = structured !== null && JSON.stringify(structured).length > MAX_STRUCTURED_CHARS;
  return {
    ...answer,
    text: answer.text.slice(0, MAX_TEXT_CHARS),
    structured: large ? null : structured,
  };
}
