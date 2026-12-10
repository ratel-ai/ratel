/**
 * The recap at the top of the Overview's agent block (`overviewSetup`): how many cards wait for the
 * member, how many asks the agent works on now, and how many cards it finished this week. What is
 * zero is left out; with nothing at all there is no recap. Pure.
 */

export interface RecapPart {
  kind: "waiting" | "working" | "done";
  /** The number as shown: "5+" when the list it comes from was cut. */
  count: string;
  label: string;
}

export function agentRecap(input: {
  waiting: number;
  working: number;
  done: number;
  /** The finished cards were cut at the list's limit: there may be more. */
  doneCapped: boolean;
}): RecapPart[] {
  const parts: RecapPart[] = [
    {
      kind: "waiting",
      count: String(input.waiting),
      label: input.waiting === 1 ? "waits for you" : "wait for you",
    },
    { kind: "working", count: String(input.working), label: "in progress" },
    {
      kind: "done",
      count: `${input.done}${input.doneCapped ? "+" : ""}`,
      label: "done this week",
    },
  ];
  const counts = { waiting: input.waiting, working: input.working, done: input.done };
  return parts.filter((part) => counts[part.kind] > 0);
}
