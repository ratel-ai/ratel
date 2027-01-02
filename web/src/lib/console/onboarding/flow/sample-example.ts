/** What Ratel does, in three parts, one word each. */
export const SAMPLE_BEATS = ["finding", "fix", "guard"] as const;

export type SampleBeat = (typeof SAMPLE_BEATS)[number];

export const SAMPLE_BEAT_LABEL: Readonly<Record<SampleBeat, string>> = {
  finding: "Find",
  fix: "Fix",
  guard: "Guard",
};

/**
 * The example of the welcome card ("See how I work"): the story of the sample project, in fixed
 * figures. They are of the example only, and the card says so: nothing here is read from a project.
 */
export const SAMPLE_EXAMPLE = {
  tool: "track_material_delivery",
  share: 18,
  failures: 23,
  calls: 128,
  fix: {
    problem: "The tool gets an order number that does not exist.",
    title: "Look up the order before tracking it",
    how: "A change to the prompt, tested on past runs. You get it as a pull request.",
  },
  guard: {
    title: "Delivery tracking fails",
    rule: "Error rate above 10% over 1 hour",
  },
} as const;
