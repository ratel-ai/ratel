import { actionClassOf } from "@/lib/readings/trace-signals/hallucinations/action-class";
import {
  onlyAsks,
  openQuestionAsk,
  openQuestionAskKey,
  openQuestionByRule,
  openQuestionOf,
} from "@/lib/readings/trace-signals/outcomes/endings/open-question";
import {
  CANT_TELL,
  type EndingReader,
  type EndingTurn,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";

/**
 * Whether the turn may have delivered before it asked: a call that may have
 * changed something worked (one of no known kind counts), or the reply gave an
 * answer first (`onlyAsks`). Calls that are not known say nothing, so it may.
 */
const mayHaveDelivered = (turn: EndingTurn, reply: string): boolean =>
  !turn.okTools?.every((tool) => actionClassOf(tool) === "read") || !onlyAsks(reply);

/**
 * `abandoned` (RTL-2334): the agent's last reply asks the person something
 * (`open-question.ts`), and the person sent nothing after it. Read only for a
 * run that is its session's last, in a session quiet for longer than the
 * session idle time, so a person still typing is not read as gone. The rules
 * decide first; a question they leave open goes to the model where the model
 * layer is on, and is not read otherwise. A turn that may have done the work
 * and then asked what is next (`mayHaveDelivered`) is `CANT_TELL`: the
 * question does not show that the task was left open. A run with an error is a failure
 * the rules already read: it is not this.
 */
export const abandoned: EndingReader = {
  cause: "abandoned",
  read: async (turns, context) => {
    const out = new Map<string, FusionCause | typeof CANT_TELL>();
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
    const open: Array<{ turn: EndingTurn; reply: string }> = [];
    const asked = (turn: EndingTurn, reply: string) =>
      out.set(turn.turnId, mayHaveDelivered(turn, reply) ? CANT_TELL : "abandoned");
    for (const turn of read) {
      const reply = replies.get(turn.runId);
      if (!reply) continue;
      const rule = openQuestionByRule(reply);
      if (rule === "question") asked(turn, reply);
      else if (rule === null) open.push({ turn, reply });
    }
    if (open.length > 0 && words.ask) {
      const verdicts = await words.ask(
        open.map(({ turn, reply }) => openQuestionAsk(turn.turnId, reply)),
      );
      for (const { turn, reply } of open)
        if (openQuestionOf(verdicts.get(openQuestionAskKey(turn.turnId)))) asked(turn, reply);
    }
    return out;
  },
};
