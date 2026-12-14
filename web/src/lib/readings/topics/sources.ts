import type { TurnSourceFilter } from "@/lib/ledger/types";
import type { TopicTurn } from "@/lib/readings/topics/asks";
import { buildTopicInsights, type InsightsInput } from "@/lib/readings/topics/stats";
import type { TopicInsights } from "@/lib/readings/topics/types";

/**
 * Intents by source (FCI-84). The topics are clustered over the whole project, so one name means
 * one thing in every source. Each placed turn knows its source (its `trace_turns` row: the agent and
 * the MCP server of its root spans), so the reading tells its numbers again over each source's own
 * turns and stores them beside the project's (`TopicInsights.bySource`). A read for one source
 * then takes that source's numbers, with no model call and no new placement.
 */

/** The busiest sources a reading keeps numbers for; the others read as having no turns. */
export const MAX_SOURCE_READINGS = 20;

/** The key a filter reads under; null for no source (the whole project). */
export function sourceKeyOf(source: TurnSourceFilter | undefined): string | null {
  const parts = [
    ...(source?.agentKey !== undefined ? [`agent:${source.agentKey}`] : []),
    ...(source?.mcpServer !== undefined ? [`mcp:${source.mcpServer}`] : []),
  ];
  return parts.length > 0 ? parts.join("|") : null;
}

/** Every key a turn is read under: its agent, its MCP server, and both together when it has both. */
export function turnSourceKeys(turn: Pick<TopicTurn, "agentKey" | "mcpServer">): string[] {
  const agent = turn.agentKey !== undefined ? sourceKeyOf({ agentKey: turn.agentKey }) : null;
  const server = turn.mcpServer !== undefined ? sourceKeyOf({ mcpServer: turn.mcpServer }) : null;
  const both =
    agent && server ? sourceKeyOf({ agentKey: turn.agentKey, mcpServer: turn.mcpServer }) : null;
  return [agent, server, both].filter((key): key is string => key !== null);
}

/**
 * The reading told for each source: the project's input with only that source's placed turns, for
 * the {@link MAX_SOURCE_READINGS} sources with the most turns. Undefined when no turn has a source,
 * so a project with one unnamed agent stores the reading it stored before.
 */
export function sourceReadings(
  input: InsightsInput,
  build: (input: InsightsInput) => TopicInsights = buildTopicInsights,
): Record<string, TopicInsights> | undefined {
  const bySource = new Map<string, InsightsInput["placed"][number][]>();
  for (const row of input.placed) {
    for (const key of turnSourceKeys(row.turn)) {
      const rows = bySource.get(key);
      if (rows) rows.push(row);
      else bySource.set(key, [row]);
    }
  }
  if (bySource.size === 0) return undefined;
  const busiest = [...bySource]
    .sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1))
    .slice(0, MAX_SOURCE_READINGS);
  return Object.fromEntries(busiest.map(([key, placed]) => [key, build({ ...input, placed })]));
}

/**
 * The reading of one source: its stored numbers, or the reading of no turns when the source had
 * none. With no source, the project's reading as stored.
 */
export function insightsForSource(
  insights: TopicInsights,
  source: TurnSourceFilter | undefined,
): TopicInsights {
  const key = sourceKeyOf(source);
  if (key === null) return insights;
  const stored = insights.bySource?.[key];
  if (stored) return stored;
  return buildTopicInsights({
    placed: [],
    topicIds: [],
    window: {
      start: new Date(insights.windowStart),
      end: new Date(insights.windowEnd),
      readFrom: new Date(insights.readFrom),
      capped: insights.capped,
    },
    selfCorrections: null,
    sessionsTrusted: insights.flowsBlocked === null,
    naming: insights.naming,
    placement: "none",
    namingHash: insights.namingHash,
  });
}
