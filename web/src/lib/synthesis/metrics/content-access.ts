import { ATTRIBUTE_PREFIX } from "@/lib/contracts/check";
import { type Query, queryProperties } from "@/lib/contracts/query";
import { holdsCapturedText } from "@/lib/synthesis/rql/domain/captured-keys";

/**
 * The first read of captured text in a query that is not RQL text, in words, or null. A filter, a
 * group-by and a funnel step tell of the text as a select does. The keys are those of RQL
 * (`holdsCapturedText`), and its compiler checks the text of kind `sql`. The names of the intents
 * are text too: a model writes them from what people ask.
 */
export function capturedRead(query: Query, pageFilter: object = {}): string | null {
  const property = [query, { filters: pageFilter }]
    .flatMap(queryProperties)
    .find(holdsCapturedText);
  if (property !== undefined) return `properties['${property}']`;
  switch (query.kind) {
    case "clusters":
      return "The query of kind clusters";
    case "step_flow":
      return query.start === "intent" ? 'The start "intent"' : null;
    case "funnel": {
      const key = query.steps
        .flatMap(({ condition }) => (condition.type === "attribute" ? [condition.path] : []))
        .filter((path) => path.startsWith(ATTRIBUTE_PREFIX))
        .map((path) => path.slice(ATTRIBUTE_PREFIX.length))
        .find(holdsCapturedText);
      return key === undefined ? null : `attributes['${key}']`;
    }
    default:
      return null;
  }
}
