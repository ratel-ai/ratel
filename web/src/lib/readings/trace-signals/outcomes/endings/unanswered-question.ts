import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";

/** `unanswered_question`: the agent asked the person a question and the session ended on it. Not produced yet: it reads nothing. */
export const unansweredQuestion: EndingReader = {
  cause: "unanswered_question",
  read: async () => new Map(),
};
