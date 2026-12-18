/**
 * PROTOTYPE (show): the three combinations of the proposal as chat pages: the
 * assistant's sentences with the `show` cards between them, in a column as wide
 * as Claude Desktop's. Open /combo/<name> on the harness.
 */
export interface ComboStep {
  user?: string;
  before?: string;
  fixture: string;
}

export interface Combo {
  title: string;
  steps: ComboStep[];
  after?: string;
}

export const COMBOS: Record<string, Combo> = {
  one: {
    title: "1 · One figure",
    steps: [
      {
        user: "How much did we spend this week?",
        before: "This week the cost went up on the week before:",
        fixture: "1 · cost",
      },
    ],
    after:
      "About 70% of it comes from support-agent, which since Tuesday uses a larger model for long replies.",
  },
  three: {
    title: "2 · Three small cards between the text",
    steps: [
      {
        user: "Why did errors go up yesterday?",
        before: "Errors went up yesterday from 9:00:",
        fixture: "2a · error spark",
      },
      {
        before: "Almost all of them fail at the same step, refund_payment. This is one:",
        fixture: "2b · run",
      },
      {
        before: "And it is the only tool that moved:",
        fixture: "2c · by tool",
      },
    ],
    after:
      "payments-api answers 502 since 9:12; a fix with a longer timeout and one retry is already proposed.",
  },
  dashboard: {
    title: "3 · A big dashboard",
    steps: [
      {
        user: "Make me a dashboard of cost per agent.",
        before: 'I made the dashboard "Cost per agent" with 6 widgets:',
        fixture: "3 · dashboard",
      },
    ],
    after: "Open it for the chart per day and the table per agent.",
  },
  worst: {
    title: "Worst case: 4 numbers, a table and health",
    steps: [
      {
        user: "How is the support agent this week?",
        before: "Here is the week:",
        fixture: "worst case",
      },
    ],
  },
};
