import { claimWithoutCall } from "@/lib/readings/trace-signals/hallucinations/claims";
import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";

/**
 * `claimed_without_action`: the turn's reply says an action was done ("I've
 * sent the email", "Archived the project"), and no call of that kind of
 * action worked in the turn (`claimWithoutCall`, the rule the hallucination
 * kind `claimed_without_call` reads). A claim with no known verb, a reply
 * that admits the failure, and a turn where a call of no known kind worked
 * are not read.
 *
 * Read only where replies are captured (`context.replies`); otherwise it is
 * not run, and the run summary lists it as unread. PRIVACY: the reply is read
 * in memory; only the cause is kept.
 */
export const claimedWithoutAction: EndingReader = {
  cause: "claimed_without_action",
  readable: (context) => context.replies !== undefined,
  read: async (turns, context) => {
    const out = new Map<string, FusionCause>();
    const replies = context.replies;
    if (!replies) return out;
    for (const turn of turns) {
      const reply = replies.get(turn.turnId);
      if (reply && turn.okTools && claimWithoutCall(reply, turn.okTools) !== null)
        out.set(turn.turnId, "claimed_without_action");
    }
    return out;
  },
};
