import {
  type FeedbackCall,
  type FeedbackDetails,
  type FeedbackTool,
  feedbackCallOf,
  parseFeedback,
  splitToolName,
} from "@/lib/ingest/agent-feedback/calls";

/**
 * Agent feedback as its page and `list_agent_feedback` show it: one item for each call to a feedback
 * tool, from the stored spans. Pure.
 */

/** A stored span that may be a feedback call. */
export interface FeedbackRow {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  sessionId: string | null;
  agent: string | null;
  mcpServer: string | null;
  toolName: string;
  callId: string | null;
  /** The call's arguments as captured, JSON text; null when they were not. */
  args: string | null;
  failed: boolean;
  startedAt: Date;
  durationMs: number;
}

export interface CatalogTool {
  toolId: string;
  name: string;
}

export interface FeedbackTarget {
  /** The catalog tool's name; without a match, the name the agent wrote. */
  name: string;
  /** Null: no catalog tool, or more than one, has this name. */
  toolId: string | null;
}

export interface FeedbackItem extends Omit<FeedbackDetails, "target"> {
  traceId: string;
  spanId: string;
  sessionId: string | null;
  at: string;
  agent: string | null;
  /** The MCP server that offers the feedback tool. */
  server: string | null;
  /** The server is named only in the call's arguments, which are captured text. */
  serverInArguments: boolean;
  tool: FeedbackTool;
  target: FeedbackTarget | null;
  /** The call to the feedback tool failed: the tool's owner may not have the report. */
  failed: boolean;
}

export interface TargetCount {
  /** Null: the feedback names no tool. */
  target: FeedbackTarget | null;
  count: number;
  lastAt: string;
}

export interface FeedbackFilters {
  limit: number;
  /** A target's name or catalog id. */
  target?: string;
  server?: string;
}

export interface FeedbackPage {
  items: FeedbackItem[];
  /** How many items match the filters. */
  total: number;
  /** Every target of the window, whatever the filters: the most reported first, no target last. */
  targets: TargetCount[];
}

type Candidate = { row: FeedbackRow; call: FeedbackCall; details: FeedbackDetails };

/** The feedback items of the rows, newest first. */
export function buildFeedback(
  rows: readonly FeedbackRow[],
  catalog: readonly CatalogTool[],
): FeedbackItem[] {
  const match = catalogMatcher(catalog);
  return oneGroupPerCall(rows.flatMap(candidateOf))
    .map((group) => itemOf(group, match))
    .sort((a, b) => b.at.localeCompare(a.at) || a.spanId.localeCompare(b.spanId));
}

/**
 * The items for a caller who may not read captured text. The arguments are captured text, so what
 * stays of them is only a target that the catalog has: no server that a gateway call names there.
 */
export function withoutContent(items: readonly FeedbackItem[]): FeedbackItem[] {
  return items.map((item) => ({
    ...item,
    server: item.serverInArguments ? null : item.server,
    target: item.target?.toolId ? item.target : null,
    message: null,
    category: null,
    severity: null,
    extra: [],
  }));
}

export function feedbackPage(
  items: readonly FeedbackItem[],
  { limit, target, server }: FeedbackFilters,
): FeedbackPage {
  const matching = items.filter(
    (item) =>
      (target === undefined || item.target?.name === target || item.target?.toolId === target) &&
      (server === undefined || item.server === server),
  );
  return { items: matching.slice(0, limit), total: matching.length, targets: countTargets(items) };
}

function candidateOf(row: FeedbackRow): Candidate[] {
  const call = feedbackCallOf(row.toolName, row.args);
  return call ? [{ row, call, details: parseFeedback(call.args) }] : [];
}

/**
 * The candidates of each call together. One call can leave several spans: the framework's tool span,
 * the MCP client's and the server's. Two spans of a trace are one call when they share a call id at
 * the same time (some SDKs number the calls of each answer again), when one is the parent of the
 * other, or when one runs inside the other and says the same.
 */
function oneGroupPerCall(candidates: readonly Candidate[]): Candidate[][] {
  const byTrace = new Map<string, Candidate[][]>();
  for (const candidate of candidates) {
    const groups = byTrace.get(candidate.row.traceId) ?? [];
    // A span can join two groups that were apart until it came.
    const [same, others] = partition(groups, (group) =>
      group.some((other) => isSameCall(candidate, other)),
    );
    byTrace.set(candidate.row.traceId, [...others, [...same.flat(), candidate]]);
  }
  return [...byTrace.values()].flat();
}

function isSameCall(a: Candidate, b: Candidate): boolean {
  if (a.row.callId !== null && a.row.callId === b.row.callId && overlap(a.row, b.row)) return true;
  if (a.row.parentSpanId === b.row.spanId || b.row.parentSpanId === a.row.spanId) return true;
  const { message } = a.details;
  return (
    message !== null &&
    message === b.details.message &&
    (isInside(a.row, b.row) || isInside(b.row, a.row))
  );
}

const endOf = (row: FeedbackRow) => row.startedAt.getTime() + row.durationMs;

function overlap(a: FeedbackRow, b: FeedbackRow): boolean {
  return a.startedAt.getTime() <= endOf(b) && b.startedAt.getTime() <= endOf(a);
}

function isInside(inner: FeedbackRow, outer: FeedbackRow): boolean {
  return inner.startedAt >= outer.startedAt && endOf(inner) <= endOf(outer);
}

/** The outermost span is the agent's own, so it leads; the others fill what it does not say. */
function itemOf(
  group: Candidate[],
  match: (name: string, server: string | null) => FeedbackTarget,
) {
  const ids = new Set(group.map(({ row }) => row.spanId));
  const ordered = [...group].sort(
    (a, b) =>
      Number(ids.has(a.row.parentSpanId ?? "")) - Number(ids.has(b.row.parentSpanId ?? "")) ||
      a.row.startedAt.getTime() - b.row.startedAt.getTime() ||
      b.row.durationMs - a.row.durationMs,
  );
  const lead = ordered[0] as Candidate;
  const { target, ...details } = (ordered.find((one) => one.details.captured) ?? lead).details;
  const first = <T>(read: (candidate: Candidate) => T | null): T | null =>
    ordered.map(read).find((value) => value !== null) ?? null;
  const fromTrace = first(({ call }) => (call.serverInArguments ? null : call.server));
  const inArguments = first(({ call }) => call.server);
  // A gateway's own span names the gateway, so the server in its arguments comes before that one.
  const server = fromTrace ?? inArguments ?? first(({ row }) => row.mcpServer);
  return {
    traceId: lead.row.traceId,
    spanId: lead.row.spanId,
    sessionId: first(({ row }) => row.sessionId),
    at: lead.row.startedAt.toISOString(),
    agent: first(({ row }) => row.agent),
    server,
    serverInArguments: fromTrace === null && inArguments !== null,
    tool: lead.call.tool,
    target: target === null ? null : match(target, server),
    ...details,
    failed: group.some(({ row }) => row.failed),
  } satisfies FeedbackItem;
}

/**
 * The catalog tool that a name means: the one with that id, the only one with that name, the only one
 * of the same server with that name, or the only one with that name on any server. Never a guess
 * between two.
 */
function catalogMatcher(catalog: readonly CatalogTool[]) {
  const byId = new Map(catalog.map((tool) => [tool.toolId, tool]));
  const byName = grouped(catalog, (tool) => tool.name);
  const byBareName = grouped(
    catalog.map((tool) => {
      const { server, name } = splitToolName(tool.name);
      return { tool, name, server: server ?? splitToolName(tool.toolId).server };
    }),
    ({ name }) => name,
  );
  const only = <T>(found: readonly T[] | undefined): T | undefined =>
    found?.length === 1 ? found[0] : undefined;
  return (written: string, feedbackServer: string | null): FeedbackTarget => {
    const named = splitToolName(written);
    const candidates = byBareName.get(named.name) ?? [];
    const ofServer = (server: string | null) =>
      candidates.filter((one) => server && one.server?.toLowerCase() === server.toLowerCase());
    const found =
      byId.get(written) ??
      only(byName.get(written)) ??
      only(ofServer(named.server ?? feedbackServer))?.tool ??
      // A name with a server of its own never means the tool of another server.
      only(named.server ? candidates.filter((one) => one.server === null) : candidates)?.tool;
    return found ? { name: found.name, toolId: found.toolId } : { name: written, toolId: null };
  };
}

function grouped<T>(values: readonly T[], keyOf: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const group = groups.get(keyOf(value));
    if (group) group.push(value);
    else groups.set(keyOf(value), [value]);
  }
  return groups;
}

function countTargets(items: readonly FeedbackItem[]): TargetCount[] {
  const counts = new Map<string | null, TargetCount>();
  // Newest first, so the first item of a target has its last time.
  for (const { target, at } of items) {
    const key = target ? `${target.toolId ? "id" : "name"}:${target.toolId ?? target.name}` : null;
    const known = counts.get(key);
    if (known) known.count += 1;
    else counts.set(key, { target, count: 1, lastAt: at });
  }
  return [...counts.values()].sort(
    (a, b) =>
      Number(a.target === null) - Number(b.target === null) ||
      b.count - a.count ||
      b.lastAt.localeCompare(a.lastAt),
  );
}

function partition<T>(values: readonly T[], test: (value: T) => boolean): [T[], T[]] {
  const yes: T[] = [];
  const no: T[] = [];
  for (const value of values) (test(value) ? yes : no).push(value);
  return [yes, no];
}
