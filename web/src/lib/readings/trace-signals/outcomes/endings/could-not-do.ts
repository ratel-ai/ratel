import { actionClassOf } from "@/lib/readings/trace-signals/hallucinations/action-class";
import { CANT_TELL, type EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import {
  opensWithRefusal,
  readRefusal,
} from "@/lib/readings/trace-signals/outcomes/refusal-reading";

/**
 * `could_not_do`: the turn's reply opens by saying the agent cannot do what was
 * asked and gives nothing else (`readRefusal`: `cannot`), and no call that may
 * have changed something worked in the turn: only lookups did. A call of no
 * known kind may be the action, so it keeps the turn out.
 *
 * A reply that only says something was not found, seen or reached (`no_data`)
 * is no cause: it may be the right answer. The turn is `CANT_TELL`, and a task
 * that ends on it is `unknown`.
 *
 * Read only where replies are captured (`context.replies`), and only in a turn
 * whose ask is known (`context.asks`): without it, nothing shows that the
 * reply is not a right answer. PRIVACY: both are read in memory; only the
 * cause is kept.
 */
export const couldNotDo: EndingReader = {
  cause: "could_not_do",
  readable: (context) => context.replies !== undefined && context.asks !== undefined,
  read: async (turns, context) => {
    const { replies, asks } = context;
    const out = new Map<string, FusionCause | typeof CANT_TELL>();
    const onlyRead = turns.filter(
      (turn) =>
        opensWithRefusal(replies?.get(turn.turnId)) &&
        turn.okTools?.every((tool) => actionClassOf(tool) === "read"),
    );
    if (!asks || onlyRead.length === 0) return out;
    const asked = await asks(onlyRead.map((turn) => turn.turnId));
    for (const { turnId } of onlyRead) {
      const refusal = readRefusal(replies?.get(turnId), asked.get(turnId));
      if (refusal) out.set(turnId, refusal === "cannot" ? "could_not_do" : CANT_TELL);
    }
    return out;
  },
};
