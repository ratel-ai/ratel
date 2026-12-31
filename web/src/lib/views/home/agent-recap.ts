/**
 * The words of the header row over the agent's cards on the Overview: how many cards are for the
 * member, how many asks the agent works on now, and how many cards it finished this week. A note
 * at zero is left out. Pure.
 */

export interface PileWords {
  title: string;
  notes: string[];
}

export function pileWords(input: {
  /** The cards that wait for the member (`countedCards`). */
  waiting: number;
  /** Every card of the pile, with Ratel's own offer. */
  cards: number;
  working: number;
  done: number;
  /** The finished cards were cut at the list's limit: there may be more. */
  doneCapped: boolean;
}): PileWords {
  const { waiting, cards, working, done, doneCapped } = input;
  return {
    title:
      cards === 0
        ? "All quiet"
        : waiting === 0
          ? "A suggestion for you"
          : `${waiting} ${waiting === 1 ? "card" : "cards"} for you`,
    notes: [
      ...(working > 0 ? [`${working} in progress`] : []),
      ...(done > 0 ? [`${done}${doneCapped ? "+" : ""} done this week`] : []),
    ],
  };
}
