import { causeFix } from "./cause-fixes";
import type { FixKind } from "./kinds";
import type { SessionIssueInput } from "./session-issues";
import { limitWords, type SessionSuggestion } from "./session-suggestions";

/**
 * The changes Ratel can state without reading the customer's code: the whole
 * change is in what they sent. An error's own words give a limit, the tool to
 * use instead, or the account to connect; the tool catalog shows that a schema
 * or a description does not say it yet. Anything else a pattern in the traces
 * points at (a detour, one agent failing more, a bare code) needs the code to
 * say what to change: it is shown as an issue with its evidence, never as a fix.
 *
 * An issue's cause can state a change in full too: a limit, a page size or an
 * error status (`cause-fixes.ts`).
 *
 * Lists of allowed values are left out on purpose: a hint never keeps them
 * (`hints.ts`), and they often differ per workspace. Pure.
 */

/** A tool as the project's catalog describes it. */
export interface CatalogTool {
  id: string;
  name: string;
  description: string;
  inputSchema: unknown;
}

export interface CodeFreeFix {
  kind: FixKind;
  suggestion: SessionSuggestion;
}

type Issue = Pick<
  SessionIssueInput,
  | "kind"
  | "toolIds"
  | "occurrences"
  | "calls"
  | "sessions"
  | "metrics"
  | "error"
  | "hint"
  | "windowDays"
>;

const count = (n: number): string => Math.round(n).toLocaleString("en-US");
const plural = (n: number, one: string): string =>
  `${count(n)} ${Math.round(n) === 1 ? one : `${one}s`}`;

/** A catalog by id and by name. */
export function catalogIndex(tools: readonly CatalogTool[]): ReadonlyMap<string, CatalogTool> {
  const index = new Map<string, CatalogTool>();
  for (const tool of tools) index.set(tool.name, tool);
  for (const tool of tools) index.set(tool.id, tool);
  return index;
}

/** The schema's own property for an argument an error names, whatever case the error wrote it in. */
function propertyOf(
  schema: unknown,
  argument: string,
): { name: string; property: Record<string, unknown> } | null {
  if (!schema || typeof schema !== "object") return null;
  const properties = (schema as Record<string, unknown>).properties;
  if (!properties || typeof properties !== "object") return null;
  const found = Object.entries(properties as Record<string, unknown>).filter(
    ([name]) => name.toLowerCase() === argument.toLowerCase(),
  );
  const [name, property] = found[0] ?? [];
  return found.length === 1 && name && property && typeof property === "object"
    ? { name, property: property as Record<string, unknown> }
    : null;
}

const isType = (property: Record<string, unknown>, type: string): boolean =>
  property.type === type || (Array.isArray(property.type) && property.type.includes(type));

/** Whether a text already states a number, with or without its thousands separators. */
const states = (text: string, value: number): boolean =>
  new RegExp(`(?<![\\d,.])${value}(?![\\d,]*\\d)`).test(text.replace(/(\d),(?=\d{3})/g, "$1"));

const mentions = (text: string, tool: CatalogTool): boolean =>
  [tool.id, tool.name].some((word) =>
    new RegExp(
      `(?<![A-Za-z0-9_])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_])`,
      "i",
    ).test(text),
  );

/** The fix for one error when its whole change is known without code; null otherwise. `catalog` is null when the project sent none. */
export function codeFreeFix(
  issue: Issue,
  catalog: ReadonlyMap<string, CatalogTool> | null,
  name: (id: string) => string = (id) => id,
): CodeFreeFix | null {
  // A limit, a page size or an error status, named from the issue's cause.
  const fromCause = causeFix(issue, name);
  if (fromCause) return fromCause;
  if (issue.kind !== "error_group" || !issue.error || issue.error.noDetail || !issue.hint)
    return null;
  const toolId = issue.toolIds[0];
  if (!toolId) return null;
  const tool = name(toolId);
  const { hint } = issue;
  const covered =
    typeof issue.metrics.coveredDays === "number" && issue.metrics.coveredDays > 0
      ? Math.min(issue.metrics.coveredDays, issue.windowDays)
      : issue.windowDays;
  const watch = `Failed calls of ${tool} with this error: ${count(issue.calls)} in ${plural(issue.sessions, "session")} over the last ${plural(covered, "day")}.`;

  switch (issue.error.errorClass) {
    case "limit":
    case "validation": {
      const { limit, argument } = hint;
      if (!limit || !argument || (limit.unit !== "characters" && limit.unit !== "items"))
        return null;
      const entry = catalog?.get(toolId);
      const found = entry ? propertyOf(entry.inputSchema, argument) : null;
      if (!found) return null;
      const [type, keyword] =
        limit.unit === "characters"
          ? (["string", "maxLength"] as const)
          : (["array", "maxItems"] as const);
      if (!isType(found.property, type)) return null;
      // Already stated: the schema has the keyword, or a description gives the number. Then the agent is not missing it.
      if (
        typeof found.property[keyword] === "number" ||
        states(String(found.property.description ?? ""), limit.value) ||
        states(entry!.description, limit.value)
      )
        return null;
      return {
        kind: "schema",
        suggestion: {
          what: `State the ${limitWords(limit)} limit on ${found.name} in ${tool}'s input schema.`,
          steps: [
            `Set ${keyword}: ${limit.value} on ${found.name}.`,
            `Say the limit in ${found.name}'s description, so the agent reads it before the call.`,
          ],
          rule: "A limit belongs in the schema. The agent then stays under it on the first call instead of finding it by failing.",
          watch,
          basis: "message",
          size: "schema",
          undo: `Remove ${keyword} and the sentence from ${found.name}'s description.`,
        },
      };
    }
    case "wrong_tool": {
      const other = hint.tool ? catalog?.get(hint.tool) : undefined;
      const entry = catalog?.get(toolId);
      if (!other || !entry || other.id === entry.id || mentions(entry.description, other))
        return null;
      return {
        kind: "tell-apart",
        suggestion: {
          what: `Say in ${tool}'s description when to use ${name(other.id)} instead.`,
          steps: [
            `Add one sentence to ${tool}'s description: for the case this error describes, use ${name(other.id)}.`,
            "Keep the error as it is: it already names the other tool.",
          ],
          rule: "If an error sends the agent to another tool, the description should have sent it there first.",
          watch,
          basis: "message",
          size: "description",
          undo: `Remove the sentence from ${tool}'s description.`,
        },
      };
    }
    case "not_connected": {
      if (!hint.account) return null;
      return {
        kind: "connect",
        suggestion: {
          what: `Connect ${hint.account} for the people who use this agent: ${tool} cannot run without it.`,
          steps: [
            `Connect ${hint.account} where your agent's connections are set up.`,
            "If only some people lack it, the failing sessions say whose it is.",
          ],
          rule: "A tool that needs a login cannot work until the account is connected. The agent cannot connect it by itself.",
          watch,
          basis: "message",
          size: "account",
          undo: `Disconnect ${hint.account}.`,
        },
      };
    }
    default:
      return null;
  }
}
