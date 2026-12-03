/**
 * Which send a key press makes in the agent composer. Enter is the main action: with a "here"
 * action (the Overview and the floating agent) it works with the member here, in the thread;
 * Cmd+Enter (Ctrl+Enter outside macOS) asks in the background, and the answer comes back as a
 * card. Without a "here" action (the Agent page) every send is the one send. The send button and
 * the suggested prompts follow Enter.
 */
export type SendTarget = "here" | "background";

export function sendTarget({
  modifier,
  hasHere,
}: {
  /** Cmd (macOS) or Ctrl was held. */
  modifier: boolean;
  hasHere: boolean;
}): SendTarget {
  return hasHere && !modifier ? "here" : "background";
}
