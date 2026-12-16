import {
  openQuestionAsk,
  openQuestionAskKey,
  openQuestionByRule,
  openQuestionOf,
} from "@/lib/readings/trace-signals/outcomes/endings/open-question";
import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";

/**
 * `unanswered_question`: the agent's last reply asks the person something
 * (`open-question.ts`), and the person sent nothing after it. Read only for a
 * run that is its session's last, in a session quiet for longer than the
 * session idle time, so a person still typing is not read as gone. The rules
 * decide first; a question they leave open goes to the model where the model
 * layer is on, and is not read otherwise. A run with an error is a failure
 * the rules already read: it is not this.
 */
export const unansweredQuestion: EndingReader = {
  cause: "unanswered_question",
  read: async (turns, context) => {
    const out = new Map<string, FusionCause>();
    const words = context.words;
    if (!words) return out;
    const runs = turns.filter(
      (turn): turn is typeof turn & { runId: string } =>
        turn.runId !== null && context.runs.get(turn.runId)?.failed !== true,
    );
    if (runs.length === 0) return out;
    const last = await words.quietLastTurns(runs.map((turn) => turn.turnId));
    const read = runs.filter((turn) => last.has(turn.turnId));
    if (read.length === 0) return out;
    const replies = await words.replies(read.map((turn) => turn.runId));
    const open: Array<{ turnId: string; reply: string }> = [];
    for (const turn of read) {
      const reply = replies.get(turn.runId);
      if (!reply) continue;
      const rule = openQuestionByRule(reply);
      if (rule === "question") out.set(turn.turnId, "unanswered_question");
      else if (rule === null) open.push({ turnId: turn.turnId, reply });
    }
    if (open.length > 0 && words.ask) {
      const verdicts = await words.ask(
        open.map(({ turnId, reply }) => openQuestionAsk(turnId, reply)),
      );
      for (const { turnId } of open)
        if (openQuestionOf(verdicts.get(openQuestionAskKey(turnId))))
          out.set(turnId, "unanswered_question");
    }
    return out;
  },
};
