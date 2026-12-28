import {
  type ActionClass,
  actionClassOf,
} from "@/lib/readings/trace-signals/hallucinations/action-class";
import { claimedActionClasses } from "@/lib/readings/trace-signals/hallucinations/claims";
import { CANT_TELL, type EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";

/**
 * The action class the reply claims and no call made: `okTools` are the tool
 * ids of the turn's calls that worked. Null when every claim has its call, and
 * where it cannot be told: a claim with no known verb, or a turn where a call
 * of no known class worked (it may be the action).
 */
export function claimWithoutCall(
  reply: string | null | undefined,
  okTools: readonly string[],
): ActionClass | null {
  const done = okTools.map(actionClassOf);
  if (done.includes(null)) return null;
  return [...claimedActionClasses(reply)].find((claimed) => !done.includes(claimed)) ?? null;
}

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
