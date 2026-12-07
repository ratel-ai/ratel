import {
  CONTENT_LABEL,
  contentWasTurnedOff,
  isToolProvider,
  type ProjectProfile,
  type ReadProfile,
  type ResolvedProfile,
  WATCH_LABEL,
  wordsMeasurable,
} from "@/lib/readings/trace-signals/project-profile";

/**
 * What the console says where a person's message would be, by what the
 * project is (RTL-410). One source for Session replay, the Sessions list, the
 * trace's Conversation tab, the Run panel and the span I/O panel, so they never
 * disagree. "Not captured" only when the words were turned off
 * (`structure_only`, `partial`): an agent host or a tool server never had a
 * message here, so it says where the ask lives instead. Pure; no em dashes.
 *
 * A null profile (unreadable) returns null everywhere:
 * the caller keeps the words it had.
 *
 * With `flows` and no kind (`watch` null, ADR-0020) it reads the step types only: traces without a
 * model call say there is no message in them, never "not captured"; model calls without their
 * words still say capture is off.
 */

type Profile = Pick<ReadProfile, "watch" | "content">;

/** How a missing message reads: turned off, never here, or nothing to say (the words are there). */
export type AskAbsence = "turned_off" | "elsewhere" | null;

export interface AskCopy {
  absence: Exclude<AskAbsence, null>;
  /** One short headline. */
  title: string;
  /** One or two sentences under it. */
  detail: string;
}

/** Where the ask lives, for a project that never had one here. */
const ELSEWHERE: Readonly<Record<ProjectProfile["watch"], AskCopy | null>> = {
  agent_host: {
    absence: "elsewhere",
    title: "The ask went to the calling agent",
    detail:
      "This run is an agent (Claude Code, Codex) calling your tools. The person's message went to that agent, not to this service, so there is no message to capture here.",
  },
  tool_server: {
    absence: "elsewhere",
    title: "The ask lives with the client",
    detail:
      "Each request is one tool call from an MCP client. The person's message stayed with the client that called it.",
  },
  search_gateway: {
    absence: "elsewhere",
    title: "The search query is the ask",
    detail:
      "Agents search your catalog through this gateway. The query each search carries is the ask.",
  },
  pipeline: {
    absence: "elsewhere",
    title: "Started by a schedule or a trigger",
    detail: "Nobody wrote a message for this run: a schedule, a trigger or another job started it.",
  },
  conversational: null,
};

/** No kind, no model call: what the traces show is all there is (ADR-0020). */
const NO_MESSAGE: AskCopy = {
  absence: "elsewhere",
  title: "No message in these traces",
  detail:
    "These traces hold no model call, so there is no message to capture. The steps show what ran.",
};

const TURNED_OFF: AskCopy = {
  absence: "turned_off",
  title: "Message content isn't captured",
  detail:
    "The message arrived with its text empty: content capture is off. Turn it on in your SDK to read what was asked.",
};

const PARTLY: AskCopy = {
  absence: "turned_off",
  title: "This message wasn't captured",
  detail:
    "Some of this project's messages arrive with their text and some without. Turn content capture on everywhere to read every ask.",
};

/**
 * What to say where the message would be, or null when the profile is unknown
 * (unreadable) or the words are simply there. With text sent and still no
 * message on a turn, the caller says what it said before.
 */
export function askCopy(profile: Profile | null): AskCopy | null {
  if (!profile) return null;
  const elsewhere = profile.watch ? ELSEWHERE[profile.watch] : NO_MESSAGE;
  if (elsewhere && profile.content === "none_by_design") return elsewhere;
  if (profile.content === "structure_only") return TURNED_OFF;
  if (profile.content === "partial") return PARTLY;
  return elsewhere && !wordsMeasurable(profile) ? elsewhere : null;
}

/** Whether a missing message may read as "not captured" here. Unknown (unreadable) keeps today's copy. */
export function mayCallNotCaptured(profile: Profile | null): boolean {
  return !profile || contentWasTurnedOff(profile) || profile.content === "text";
}

/** The Sessions list's "First message" when none arrived. */
export function firstMessageFallback(profile: Profile | null): string {
  if (!profile || mayCallNotCaptured(profile)) return "Not captured";
  if (profile.watch === null) return "No message";
  switch (profile.watch) {
    case "agent_host":
      return "Agent run";
    case "tool_server":
      return "Tool call";
    case "search_gateway":
      return "Search";
    case "pipeline":
      return "Scheduled run";
    default:
      return "Not captured";
  }
}

/**
 * Agent hosts and tool servers read as runs on a time axis, not as a chat. With no kind: traces
 * without a model call, the same thing read from the steps.
 */
export function readsAsRuns(profile: Profile | null): boolean {
  if (!profile) return false;
  if (profile.watch === null) return profile.content === "none_by_design";
  return isToolProvider({ watch: profile.watch });
}

/** "Agent host · No words here by design", for the "Detected as" line. */
export function profileLabel(profile: ProjectProfile): string {
  return `${WATCH_LABEL[profile.watch]} · ${CONTENT_LABEL[profile.content]}`;
}

/** "Detected as Agent host · No words here by design", or what was set over it; null without a kind. */
export function detectedLine(profile: ReadProfile): string | null {
  if (profile.watch === null) return null;
  return kindLine({ ...profile, watch: profile.watch });
}

function kindLine(profile: ResolvedProfile): string {
  if (!profile.detected) return `Read as ${profileLabel(profile)} until the first reading.`;
  if (!profile.overridden) return `Detected as ${profileLabel(profile.detected)}.`;
  return `Set to ${profileLabel(profile)}. Detected as ${profileLabel(profile.detected)}.`;
}

/** The line a signal that needs words shows for a project without them. */
export const NOT_MEASURED_WORDS = "Not measured for this kind of project";

/** Why: the reading reads the person's words, and this project sends none. */
export function notMeasuredReason(profile: Profile): string {
  if (profile.content === "none_by_design" && profile.watch === null)
    return "These traces hold no model call, and this reading needs the words of each ask.";
  return profile.content === "none_by_design" && profile.watch
    ? `${WATCH_LABEL[profile.watch]}s send no words, and this reading needs them.`
    : "This reading needs the words of each ask, and content capture is off.";
}

/** Whether a reading that needs words is "Not measured" here (never 0%). Unknown (unreadable): measured as before. */
export function wordsNotMeasured(profile: Profile | null): boolean {
  return !!profile && !wordsMeasurable(profile);
}
