import { INVOKE_TOOL_ID, innerToolId } from "@/lib/ingest/gateway-tools";
import { cutText } from "@/lib/platform/storable";

/**
 * Agent feedback: the calls an agent makes to report a problem with its own tools. Pure: which tool
 * calls are feedback, and what their arguments say. Ingest and the readers share this one rule.
 *
 * A call counts by the exact name of a tool that is made for this. A name that only holds the word
 * "feedback" does not count: `submit_feedback` is a product tool that takes what end users say.
 */

/** The tools whose calls are agent feedback, by the last part of the name. */
export const FEEDBACK_TOOLS = ["give_feedback", "agentweb_feedback", "agent-feedback"] as const;
export type FeedbackTool = (typeof FEEDBACK_TOOLS)[number];

/** Tools that run another tool, which their arguments name: the Ratel gateway's, and the one tool of a server that takes commands. */
export const WRAPPER_TOOLS = [INVOKE_TOOL_ID, "exec"] as const;

export interface FeedbackCall {
  tool: FeedbackTool;
  /** The feedback tool's own arguments; null when they were not captured or cannot be read. */
  args: Record<string, unknown> | null;
  /** The MCP server that the name carries, when it carries one. */
  server: string | null;
  /** The name, so the server too, comes from a gateway call's arguments: captured text. */
  serverInArguments: boolean;
}

export interface FeedbackDetails {
  /** False when the arguments were not captured: every other field is empty. */
  captured: boolean;
  /** The tool the feedback is about, as the agent wrote it. */
  target: string | null;
  message: string | null;
  category: string | null;
  severity: string | null;
  /** The other fields, as text. */
  extra: { name: string; value: string }[];
}

const MAX_MESSAGE = 4_000;
const MAX_FIELD = 200;
const MAX_EXTRA_VALUE = 500;
const MAX_EXTRA = 12;
/** What a client puts between a server and its tool: `mcp__server__tool`, `server.tool`, … */
const SEPARATORS = ["__", ".", "/", ":"] as const;
/** The longest tool name that ingest keeps. A longer one is no feedback tool. */
const MAX_TOOL_NAME = 256;
/**
 * Some MCP servers have one `exec` tool that takes a command line, `call <tool> {json}`. Only a whole
 * command that calls `agent-feedback` is feedback: a search for that name, or a shell line, is not.
 */
const EXEC_CALL = /^\s*call(?:\s+--[a-z-]+)*\s+(?:[\w-]+:)?agent-feedback\s+(\{[\s\S]*)$/;
const TARGET_KEYS = ["tool_name", "toolName", "tool"] as const;
const MESSAGE_KEYS = ["message", "feedback", "summary", "text"] as const;
const CATEGORY_KEYS = ["category", "feedback_type"] as const;
const SEVERITY_KEYS = ["severity"] as const;

/** The feedback call that a tool call is, or null. `rawArgs`: JSON text or a value, as captured. */
export function feedbackCallOf(toolName: string, rawArgs: unknown): FeedbackCall | null {
  const { server, name } = splitToolName(toolName);
  if (isFeedbackTool(name))
    return { tool: name, args: recordOf(rawArgs), server, serverInArguments: false };
  if (name === INVOKE_TOOL_ID) {
    const args = recordOf(rawArgs);
    const inner = innerToolId(args ?? undefined);
    // One level: a gateway call never runs the gateway.
    if (!args || !inner || splitToolName(inner).name === INVOKE_TOOL_ID) return null;
    const call = feedbackCallOf(inner, args.args);
    return call && { ...call, serverInArguments: true };
  }
  if (name === "exec") {
    const command = recordOf(rawArgs)?.command;
    const input = typeof command === "string" ? EXEC_CALL.exec(command)?.[1] : undefined;
    return input
      ? { tool: "agent-feedback", args: recordOf(input), server, serverInArguments: false }
      : null;
  }
  return null;
}

/** Whether a tool can make a feedback call, by its name alone: cheap, before any argument is read. */
export function mayBeFeedback(toolName: string): boolean {
  const { name } = splitToolName(toolName);
  return isFeedbackTool(name) || (WRAPPER_TOOLS as readonly string[]).includes(name);
}

/** What a feedback call says. Each field is bounded; a field of an unexpected type is left out. */
export function parseFeedback(args: Record<string, unknown> | null): FeedbackDetails {
  if (!args)
    return {
      captured: false,
      target: null,
      message: null,
      category: null,
      severity: null,
      extra: [],
    };
  const used = new Set<string>();
  const first = (keys: readonly string[], max: number): string | null => {
    for (const key of keys) {
      const value = args[key];
      if (typeof value !== "string" || !value.trim()) continue;
      used.add(key);
      return cutText(value.trim(), max);
    }
    return null;
  };
  const target = first(TARGET_KEYS, MAX_FIELD);
  const message = first(MESSAGE_KEYS, MAX_MESSAGE);
  const category = first(CATEGORY_KEYS, MAX_FIELD);
  const severity = first(SEVERITY_KEYS, MAX_FIELD);
  const extra: FeedbackDetails["extra"] = [];
  for (const [name, value] of Object.entries(args)) {
    if (extra.length === MAX_EXTRA) break;
    if (used.has(name)) continue;
    const text = typeof value === "string" ? value.trim() : (JSON.stringify(value) ?? "");
    if (!text || value === null) continue;
    extra.push({ name: cutText(name, MAX_FIELD), value: cutText(text, MAX_EXTRA_VALUE) });
  }
  return { captured: true, target, message, category, severity, extra };
}

/** A tool's name without the server that a client put before it. Linear: an exporter picks the name. */
export function splitToolName(toolName: string): { server: string | null; name: string } {
  const whole = { server: null, name: toolName };
  if (toolName.length > MAX_TOOL_NAME) return whole;
  const cuts = SEPARATORS.map((separator) => {
    const at = toolName.lastIndexOf(separator);
    return { at, end: at + separator.length };
  });
  const last = cuts.reduce((a, b) => (b.at > a.at ? b : a));
  const name = toolName.slice(last.end);
  if (last.at < 0 || !name) return whole;
  const server = toolName.slice(0, last.at).replace(/^mcp(?:__|$)/, "");
  return { server: server || null, name };
}

function isFeedbackTool(name: string): name is FeedbackTool {
  return (FEEDBACK_TOOLS as readonly string[]).includes(name);
}

/** An object, or the object that JSON text holds; null for anything else. */
export function recordOf(value: unknown): Record<string, unknown> | null {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}
