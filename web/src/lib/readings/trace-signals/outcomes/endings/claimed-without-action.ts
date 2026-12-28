import { claimWithoutCall } from "@/lib/readings/trace-signals/hallucinations/claims";
import { CANT_TELL, type EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";

/**
 * `claimed_without_action`: the turn's reply says an action was done ("I've
 * sent the email", "Archived the project"), and no call of that kind of
 * action worked in the turn (`claimWithoutCall`). A claim with no known verb,
 * a reply that admits the failure, and a turn where a call of no known kind
 * worked are not read.
 *
 * The words alone do not prove a false claim: a report on something else
 * ("the change is merged") reads the same, and on real traffic no hit of the
 * rule was a false claim. So the turn is `CANT_TELL` and does not fail, until
 * a rule passes the bar of `outcomes/bench/`.
 *
 * Read only where replies are captured (`context.replies`); otherwise it is
 * not run, and the run summary lists it as unread. PRIVACY: the reply is read
 * in memory and dropped.
 */
export const claimedWithoutAction: EndingReader = {
  cause: "claimed_without_action",
  readable: (context) => context.replies !== undefined,
  read: async (turns, context) => {
    const out = new Map<string, typeof CANT_TELL>();
    for (const { turnId, okTools } of turns) {
      const reply = context.replies?.get(turnId);
      if (reply && okTools && claimWithoutCall(reply, okTools) !== null) out.set(turnId, CANT_TELL);
    }
    return out;
  },
};
