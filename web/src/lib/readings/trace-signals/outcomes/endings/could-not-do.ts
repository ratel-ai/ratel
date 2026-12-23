import { actionClassOf } from "@/lib/readings/trace-signals/hallucinations/action-class";
import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import {
  opensWithRefusal,
  saysItCannot,
} from "@/lib/readings/trace-signals/outcomes/refusal-reading";

/**
 * `could_not_do`: the turn's reply opens by saying the agent cannot do it, or
 * lacks the data for it, and gives nothing else (`saysItCannot`), and no call
 * that may have changed something worked in the turn: only lookups did. A call
 * of no known kind may be the action, so it keeps the turn out.
 *
 * Read only where replies are captured (`context.replies`), and only in a turn
 * whose ask is known (`context.asks`): without it, nothing shows that the
 * reply is not a right answer ("no" to a yes-or-no question). PRIVACY: both
 * are read in memory; only the cause is kept.
 */
export const couldNotDo: EndingReader = {
  cause: "could_not_do",
  readable: (context) => context.replies !== undefined && context.asks !== undefined,
  read: async (turns, context) => {
    const { replies, asks } = context;
    const onlyRead = turns.filter(
      (turn) =>
        opensWithRefusal(replies?.get(turn.turnId)) &&
        turn.okTools?.every((tool) => actionClassOf(tool) === "read"),
    );
    if (!asks || onlyRead.length === 0) return new Map<string, FusionCause>();
    const asked = await asks(onlyRead.map((turn) => turn.turnId));
    return new Map(
      onlyRead
        .filter(({ turnId }) => saysItCannot(replies?.get(turnId), asked.get(turnId)))
        .map(({ turnId }) => [turnId, "could_not_do" as const]),
    );
  },
};
