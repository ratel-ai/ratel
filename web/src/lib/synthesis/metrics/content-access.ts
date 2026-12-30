import { ATTRIBUTE_PREFIX } from "@/lib/contracts/check";
import type { Query } from "@/lib/contracts/query";

/**
 * The first read in a query that can give captured text, in words, or null. A funnel step on a span
 * attribute tells of its value. The names of the intents are text too: a model writes them from what
 * people ask. An indexed trace property reads for each caller, as in RQL, and the compiler of RQL
 * checks the text of kind `sql`.
 */
export function capturedRead(query: Query): string | null {
  switch (query.kind) {
    case "clusters":
      return "The query of kind clusters";
    case "step_flow":
      return query.start === "intent" ? 'The start "intent"' : null;
    case "funnel": {
      const paths = query.steps.flatMap(({ condition }) =>
        condition.type === "attribute" ? [condition.path] : [],
      );
      const path = paths.find((one) => one.startsWith(ATTRIBUTE_PREFIX));
      return path === undefined ? null : `attributes['${path.slice(ATTRIBUTE_PREFIX.length)}']`;
    }
    default:
      return null;
  }
}
