import { turnsEndingOn } from "@/lib/readings/trace-signals/outcomes/endings/run-ending";
import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";

/** `answer_cut`: the run's last model call stopped at its output limit, so the answer is cut (`stoppedAtLimit`). */
export const answerCut: EndingReader = {
  cause: "answer_cut",
  read: async (turns, context) => turnsEndingOn("answer_cut", turns, context),
};
