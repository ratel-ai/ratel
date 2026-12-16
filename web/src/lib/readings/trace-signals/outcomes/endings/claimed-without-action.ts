import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";

/** `claimed_without_action`: the answer says an action was done, and no call did it. Not produced yet: it reads nothing. */
export const claimedWithoutAction: EndingReader = {
  cause: "claimed_without_action",
  read: async () => new Map(),
};
