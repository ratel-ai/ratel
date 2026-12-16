import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";

/** `time_limit_cut`: the run was stopped by a time limit before it answered. Not produced yet: it reads nothing. */
export const timeLimitCut: EndingReader = {
  cause: "time_limit_cut",
  read: async () => new Map(),
};
