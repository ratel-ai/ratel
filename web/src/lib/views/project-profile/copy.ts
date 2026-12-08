import {
  contentWasTurnedOff,
  type ReadProfile,
  wordsMeasurable,
} from "@/lib/readings/trace-signals/project-profile";

/**
 * What the console says where a person's message would be, from the content the traces hold
 * (ADR-0020), with no project kind. One source for Agent health, Session replay, the Sessions
 * list, the trace's Conversation tab, the Run panel and the span I/O panel, so they never
 * disagree. Traces without a model call say there is no message in them, never "not captured";
 * model calls without their words say capture is off. Pure; no em dashes.
 *
 * A null profile (`runSteps` off, or nothing read yet) returns null everywhere: the caller keeps the
 * words it had before #571.
 */

/** How a missing message reads: turned off, never here, or nothing to say (the words are there). */
export type AskAbsence = "turned_off" | "elsewhere" | null;

export interface AskCopy {
  absence: Exclude<AskAbsence, null>;
  /** One short headline. */
  title: string;
  /** One or two sentences under it. */
  detail: string;
}

/** No model call: what the traces show is all there is. */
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
 * What to say where the message would be, or null when nothing is known (`runSteps` off) or the
 * words are simply there. With text sent and still no message on a turn, the caller says what it
 * said before.
 */
export function askCopy(profile: ReadProfile | null): AskCopy | null {
  if (!profile) return null;
  switch (profile.content) {
    case "none_by_design":
      return NO_MESSAGE;
    case "structure_only":
      return TURNED_OFF;
    case "partial":
      return PARTLY;
    case "text":
      return null;
  }
}

/** Whether a missing message may read as "not captured" here. Unknown keeps today's copy. */
export function mayCallNotCaptured(profile: ReadProfile | null): boolean {
  return !profile || contentWasTurnedOff(profile) || profile.content === "text";
}

/** The Sessions list's "First message" when none arrived. */
export function firstMessageFallback(profile: ReadProfile | null): string {
  if (!profile || mayCallNotCaptured(profile)) return "Not captured";
  return "No message";
}

/** Traces without a model call read as runs on a time axis, not as a chat. */
export function readsAsRuns(profile: ReadProfile | null): boolean {
  return profile?.content === "none_by_design";
}

/** The line a signal that needs words shows for a project without them. */
export const NOT_MEASURED_WORDS = "Not measured: these traces hold no words";

/** Why: the reading reads the person's words, and these traces carry none. */
export function notMeasuredReason(profile: ReadProfile): string {
  return profile.content === "none_by_design"
    ? "These traces hold no model call, and this reading needs the words of each ask."
    : "This reading needs the words of each ask, and content capture is off.";
}

/** Whether a reading that needs words is "Not measured" here (never 0%). Unknown: measured as before. */
export function wordsNotMeasured(profile: ReadProfile | null): boolean {
  return !!profile && !wordsMeasurable(profile);
}
