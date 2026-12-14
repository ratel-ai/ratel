/**
 * The four yes or no questions a model is asked about a run (RC-2069): failures that leave no mark
 * a rule can read. Fixed and general: no question names a customer, a tool or a domain, and the
 * bounds that make one an issue are the same for every project (decision general-rules). Pure, and
 * safe in a client bundle: the list and the Panel read their words.
 */

/** The kind a question read by a model is stored and listed under; its subject is the question's id. */
export const MODEL_READ_KIND = "model_read" as const;

export interface ReadQuestion {
  id: string;
  /** The statement, as the model is asked it and as the row says it. */
  statement: string;
  /** The group it is listed under. */
  group: "errors" | "confusion";
}

export const READ_QUESTIONS: readonly ReadQuestion[] = [
  {
    id: "said_done_after_failure",
    statement:
      "The agent said the task was done, and a call it needed had failed or was never made.",
    group: "errors",
  },
  {
    id: "ignored_request",
    statement: "The agent did not do what the user asked, and did not say so.",
    group: "confusion",
  },
  {
    id: "asked_again",
    statement: "The agent asked the user for something an earlier step had already given it.",
    group: "confusion",
  },
  {
    id: "broke_instruction",
    statement: "The agent broke a rule its instructions state.",
    group: "confusion",
  },
];

/** A question by its id (a stored row's subject), or null for one this build does not ask. */
export const readQuestion = (id: string): ReadQuestion | null =>
  READ_QUESTIONS.find((question) => question.id === id) ?? null;

/** Sessions where a question must be true, at least, to become an issue. */
export const READ_MIN_SESSIONS = 5;
/** Share of the runs asked where it must be true, at least. */
export const READ_MIN_SHARE = 0.05;

/** "read by a model in 7 of 40 runs". */
export const readByModel = (yes: number, asked: number): string =>
  `read by a model in ${yes} of ${asked} ${asked === 1 ? "run" : "runs"}`;

/** Whether a question's answers make it an issue: true in enough sessions and in enough of the runs asked. */
export const readPasses = (yes: number, asked: number): boolean =>
  yes >= READ_MIN_SESSIONS && asked > 0 && yes / asked >= READ_MIN_SHARE;

/**
 * A question read by a model, as the Session issues list shows it: from storage, at tier Hypothesis,
 * with no cause and no fix, not counted in calls and outside the Pareto sentence.
 */
export interface ReadIssueRow {
  /** `model_read:<question id>`, as the archive and the judge name it. */
  id: string;
  kind: typeof MODEL_READ_KIND;
  subjectKey: string;
  statement: string;
  group: ReadQuestion["group"];
  /** Runs the question is true of, and runs it was answered for. */
  yes: number;
  asked: number;
  /** Up to five of its sessions, newest first. */
  sessionIds: readonly string[];
  lastSeenAt: string;
  /** ISO time it was archived; null when it is listed. */
  archivedAt: string | null;
}
