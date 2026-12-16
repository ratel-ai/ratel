import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";

/** `looped_out`: the run ended at a step cap, going round the same calls. Not produced yet: it reads nothing. */
export const loopedOut: EndingReader = {
  cause: "looped_out",
  read: async () => new Map(),
};
