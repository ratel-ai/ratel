import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";

/** `empty_answer`: the run ended on a final answer with no text. Not produced yet: it reads nothing. */
export const emptyAnswer: EndingReader = {
  cause: "empty_answer",
  read: async () => new Map(),
};
