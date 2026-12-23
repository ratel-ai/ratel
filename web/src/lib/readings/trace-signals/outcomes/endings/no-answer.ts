import { turnsEndingOn } from "@/lib/readings/trace-signals/outcomes/endings/run-ending";
import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";

/** `no_answer`: the run ended without an answer, its last model call cut off (`runEndedWithoutAnswer`). */
export const noAnswer: EndingReader = {
  cause: "no_answer",
  read: async (turns, context) => turnsEndingOn("no_answer", turns, context),
};
