import type { SetupCounts } from "@/lib/readings/trace-signals/setup-facts";

/**
 * What a project is, read from what it sends (RTL-410). Not every project is a
 * chat: some host someone else's agent (Beluga MCP sees the calls Claude Code
 * made to its tools, never the person's message), some are tool servers (one
 * MCP call per trace), some are search gateways, some run on a schedule. And a
 * chat may send its message slots empty because content capture is off.
 *
 * Two independent axes:
 * - **who we watch** ({@link WatchKind}): the shape of a run.
 * - **what content exists** ({@link ContentKind}): whether the words are there,
 *   were turned off (`structure_only`, `partial`), or never existed here
 *   (`none_by_design`). Only `structure_only` and `partial` may say "not captured".
 *
 * Pure: the counts come from the setup facts (`setup-facts-query.ts`), already
 * read by every signal run, and the result is stored with the run
 * (`trace_signal_runs.summary.profile`). A project setting can override it
 * ({@link resolveProfile}).
 */

export const WATCH_KINDS = [
  "conversational",
  "agent_host",
  "tool_server",
  "search_gateway",
  "pipeline",
] as const;
export type WatchKind = (typeof WATCH_KINDS)[number];

export const CONTENT_KINDS = ["text", "structure_only", "none_by_design", "partial"] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

export interface ProjectProfile {
  watch: WatchKind;
  content: ContentKind;
}

/** What a signal run stores beside the setup facts. */
export interface StoredProfile {
  version: 1;
  detected: ProjectProfile;
}

/** A project's override, either axis or both; an absent axis follows the detection. */
export interface ProfileOverride {
  watch: WatchKind | null;
  content: ContentKind | null;
}

/**
 * What the pages read a project by. With `projectProfiles`: the resolved profile, a kind and its
 * content. With `flows` alone: what content the traces hold and no kind (`watch` null, RAT-1920),
 * so every page says only what the step types it sees support.
 */
export interface ReadProfile {
  watch: WatchKind | null;
  content: ContentKind;
  detected: ProjectProfile | null;
  overridden: boolean;
}

/** The profile the console reads by: the detection, with the override on top. */
export interface ResolvedProfile extends ProjectProfile {
  /** What the data said; null before the first reading that stored one. */
  detected: ProjectProfile | null;
  /** True when a project setting changed at least one axis. */
  overridden: boolean;
}

/** At or above this share the words read as sent (`text`); above zero, `partial`. */
export const PROFILE_TEXT_SHARE = 0.9;
/** Under this share of model calls with a conversation or a user, nobody is on the other end: a pipeline. */
export const PROFILE_PIPELINE_MAX_SHARE = 0.1;

/** The profile a project reads as when nothing is known: the chat the console was built for. */
export const DEFAULT_PROFILE: ProjectProfile = Object.freeze({
  watch: "conversational",
  content: "text",
});

const share = (part: number, whole: number): number =>
  whole > 0 ? Math.min(1, Math.max(0, part / whole)) : 0;

function contentOf(textShare: number, empty: ContentKind): ContentKind {
  if (textShare >= PROFILE_TEXT_SHARE) return "text";
  return textShare > 0 ? "partial" : empty;
}

/**
 * The profile the counts show, or null when the window held nothing to read.
 *
 * - Model calls, or an SDK turn that sent the user's message: `conversational`,
 *   or `pipeline` when a system sent the prompts and no model call carries a
 *   conversation or a user (without captured prompts it stays a chat). The
 *   words are the share of model calls (or SDK turns) that carried the ask;
 *   none at all is `structure_only` (capture off).
 * - No model calls and an `invoke_agent` root: `agent_host`. The ask went to
 *   the caller's model, so there is none here unless the root carries one.
 * - No model calls, Ratel search spans: `search_gateway`; the query is the ask.
 * - Tool calls only: `tool_server`, nothing to capture by design.
 * - SDK events without model calls: `conversational`, as before.
 */
export function detectProfile(counts: SetupCounts): ProjectProfile | null {
  const { otel, sdk } = counts;
  const spans = otel.spans;
  const agentRoots = spans?.agentRoots ?? 0;
  const searchSpans = spans?.searchSpans ?? 0;
  if (otel.modelCalls > 0 || sdk.userMessages > 0) {
    const textShare = Math.max(
      share(otel.modelCallsWithPrompt, otel.modelCalls),
      share(sdk.userMessages, sdk.turns),
    );
    // A pipeline needs positive evidence: its prompts were sent by a system. A missing
    // conversation id alone is a chat that does not send one (Moonby, DeepTree).
    const pipeline =
      otel.modelCalls > 0 &&
      sdk.userMessages === 0 &&
      otel.modelCallsWithPrompt > 0 &&
      share(otel.modelCallsSystemStarted ?? 0, otel.modelCallsWithPrompt) >= PROFILE_TEXT_SHARE &&
      share(otel.modelCallsWithSession ?? 0, otel.modelCalls) < PROFILE_PIPELINE_MAX_SHARE &&
      share(otel.modelCallsWithUser ?? 0, otel.modelCalls) < PROFILE_PIPELINE_MAX_SHARE;
    return {
      watch: pipeline ? "pipeline" : "conversational",
      content: contentOf(textShare, "structure_only"),
    };
  }
  if (agentRoots > 0) {
    return {
      watch: "agent_host",
      content: contentOf(share(spans?.agentRootsWithAsk ?? 0, agentRoots), "none_by_design"),
    };
  }
  if (searchSpans > 0) {
    return {
      watch: "search_gateway",
      content: contentOf(share(spans?.searchSpansWithQuery ?? 0, searchSpans), "structure_only"),
    };
  }
  if (otel.toolRows > 0) return { watch: "tool_server", content: "none_by_design" };
  if (sdk.events > 0) {
    return { watch: "conversational", content: contentOf(0, "structure_only") };
  }
  return null;
}

/** The override over the detection; with neither, the default chat. */
export function resolveProfile(
  detected: ProjectProfile | null,
  override: ProfileOverride | null,
): ResolvedProfile {
  const base = detected ?? DEFAULT_PROFILE;
  const watch = override?.watch ?? base.watch;
  const content = override?.content ?? base.content;
  return {
    watch,
    content,
    detected,
    overridden:
      (override?.watch != null && override.watch !== detected?.watch) ||
      (override?.content != null && override.content !== detected?.content),
  };
}

/** Whether a run here starts from a person's words we could have read: a chat or a pipeline. */
export function hasConversation(profile: Pick<ProjectProfile, "watch">): boolean {
  return profile.watch === "conversational" || profile.watch === "pipeline";
}

/** Whether the words were turned off, so "not captured" is true. */
export function contentWasTurnedOff(profile: Pick<ProjectProfile, "content">): boolean {
  return profile.content === "structure_only" || profile.content === "partial";
}

/** Whether signals that read words (asked again, intents from words, reply phrases) can be measured. */
export function wordsMeasurable(profile: Pick<ProjectProfile, "content">): boolean {
  return profile.content === "text" || profile.content === "partial";
}

/** Agent hosts and tool servers: runs are someone else's agent calling our tools. */
export function isToolProvider(profile: Pick<ProjectProfile, "watch">): boolean {
  return profile.watch === "agent_host" || profile.watch === "tool_server";
}

const WATCH: ReadonlySet<string> = new Set(WATCH_KINDS);
const CONTENT: ReadonlySet<string> = new Set(CONTENT_KINDS);

export function isWatchKind(value: unknown): value is WatchKind {
  return typeof value === "string" && WATCH.has(value);
}

export function isContentKind(value: unknown): value is ContentKind {
  return typeof value === "string" && CONTENT.has(value);
}

/** The stored profile, or null for runs stored before it or junk. */
export function parseStoredProfile(value: unknown): StoredProfile | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { version?: unknown; detected?: { watch?: unknown; content?: unknown } };
  if (record.version !== 1 || !record.detected) return null;
  const { watch, content } = record.detected;
  if (!isWatchKind(watch) || !isContentKind(content)) return null;
  return { version: 1, detected: { watch, content } };
}

/** The profile as a signal run stores it; null when there is nothing to store. */
export function storedProfileOf(counts: SetupCounts): StoredProfile | null {
  const detected = detectProfile(counts);
  return detected ? { version: 1, detected } : null;
}

/** Plain words for each axis value, for settings and the "Detected as" line. */
export const WATCH_LABEL: Readonly<Record<WatchKind, string>> = {
  conversational: "Chat agent",
  agent_host: "Agent host",
  tool_server: "Tool server",
  search_gateway: "Search gateway",
  pipeline: "Pipeline",
};

export const WATCH_MEANING: Readonly<Record<WatchKind, string>> = {
  conversational: "A person asks, a model answers, tools run in between.",
  agent_host:
    "Someone else's agent (Claude Code, Codex) calls your tools. The ask went to that agent.",
  tool_server: "An MCP server: each request is one tool call.",
  search_gateway: "Agents search your catalog through it. The search query is the ask.",
  pipeline: "Model calls run on a schedule or a trigger, with nobody on the other end.",
};

export const CONTENT_LABEL: Readonly<Record<ContentKind, string>> = {
  text: "Words sent",
  structure_only: "Words turned off",
  none_by_design: "No words here by design",
  partial: "Some words sent",
};

export const CONTENT_MEANING: Readonly<Record<ContentKind, string>> = {
  text: "The messages arrive with their text.",
  structure_only: "Message slots arrive with empty text: content capture is off.",
  none_by_design: "There is no message to capture here: the ask lives with the caller.",
  partial: "Some messages arrive with their text, some without.",
};
