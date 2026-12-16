import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";

/** `tool_pending`: the run stopped with a tool call asked for and never run. Not produced yet: it reads nothing. */
export const toolPending: EndingReader = {
  cause: "tool_pending",
  read: async () => new Map(),
};
