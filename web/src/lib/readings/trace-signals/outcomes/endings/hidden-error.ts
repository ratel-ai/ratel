import type { EndingReader } from "@/lib/readings/trace-signals/outcomes/endings/types";

/** `hidden_error`: a call reported OK and its result holds an error. Not produced yet: it reads nothing. */
export const hiddenError: EndingReader = {
  cause: "hidden_error",
  read: async () => new Map(),
};
