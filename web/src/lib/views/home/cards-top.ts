import { compactCount, NO_VALUE } from "@/lib/views/home/overview-model";

/**
 * The Overview's top with `consoleRevamp` (FCI-42): what waits for a decision, in card words,
 * then one compact cycle row from the runs Ratel read to the cards it shipped. Pure.
 *
 * The cycle row's numbers, each for the Overview's window: Runs read is the window's runs (the
 * Runs stat), Problems found is Agent health's issue count (`issueGroupCount`), Waiting for you is
 * the cards in the stack, and Shipped is the cards done in the window (`CardStore.countDone`).
 * A number that could not be read is null and shows as a dash.
 */

export interface CycleNumbers {
  runsRead: number | null;
  problemsFound: number | null;
  waiting: number;
  shipped: number | null;
}

export type CycleKey = "runs" | "problems" | "waiting" | "shipped";

export interface CycleStep {
  key: CycleKey;
  label: string;
  value: string;
}

/** The headline over the cards: how many wait, and what Ratel read to find them. */
export function cardsHeadline({ waiting, window }: { waiting: number; window: number }): {
  title: string;
  line: string;
} {
  const read = `Ratel read the last ${window} days`;
  if (waiting <= 0) {
    return { title: "No cards wait for you", line: `${read}. Nothing needs a decision now.` };
  }
  return waiting === 1
    ? { title: "1 card waits for you", line: `${read} and left this for you.` }
    : {
        title: `${compactCount(waiting)} cards wait for you`,
        line: `${read} and left these for you.`,
      };
}

/** The cycle row, in reading order. */
export function cycleSteps(numbers: CycleNumbers): CycleStep[] {
  return [
    { key: "runs", label: "Runs read", value: shown(numbers.runsRead) },
    { key: "problems", label: "Problems found", value: shown(numbers.problemsFound) },
    { key: "waiting", label: "Waiting for you", value: shown(numbers.waiting) },
    { key: "shipped", label: "Shipped", value: shown(numbers.shipped) },
  ];
}

function shown(value: number | null): string {
  return value === null ? NO_VALUE : compactCount(value);
}
