import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";

/** `abandoned`: the task ended on the agent's question, which the person never answered (RTL-2334). Not produced yet: it reads nothing. */
export const abandoned: EndingReader = {
  cause: "abandoned",
  read: async () => new Map(),
};
