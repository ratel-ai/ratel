import { ATTRIBUTE_PREFIX } from "@/lib/contracts/check";
import type { Query } from "@/lib/contracts/query";
import { contentRefusal, readsWithoutContent } from "@/lib/synthesis/rql/domain/content-access";
import { ERROR_CODE_KEYS, isErrorCode } from "@/lib/synthesis/rql/domain/error-code";
import type { RqlError } from "@/lib/synthesis/rql/domain/errors";

/**
 * Why a query needs content access, or null: the rule of RQL for the other kinds. A funnel step on a
 * span attribute tells of its value, so it reads a safe key or a key that the project indexed. The
 * names of the intents are text too: a model writes them from what people ask. An indexed trace
 * property reads for each caller, and the compiler of RQL checks the text of kind `sql`.
 */
export function contentProblem(query: Query, indexed: readonly string[]): RqlError | null {
  if (query.kind === "clusters" || (query.kind === "step_flow" && query.start === "intent"))
    return INTENT_NAMES;
  const key =
    attributeKeys(query).find((one) => !readsWithoutContent(one, indexed)) ?? errorTypeStep(query);
  return key === undefined ? null : contentRefusal({ key });
}

const INTENT_NAMES: RqlError = {
  code: "no_content_access",
  message:
    "This query reads the names of the intents, which a model writes from what people ask, and it runs with no content access.",
  fix: 'Start a step flow at "agent" or "none". Or get content access: a project admin turns on content reading in project Settings, and gives an API key the content:read permission.',
};

/** The span attributes that the steps of a funnel test. */
export function attributeKeys(query: Query): string[] {
  return attributeSteps(query).map(({ key }) => key);
}

/** The error type of a step that does more than test for one code. */
function errorTypeStep(query: Query): string | undefined {
  return attributeSteps(query).find(
    ({ key, op, value }) =>
      ERROR_CODE_KEYS.includes(key) &&
      op !== "exists" &&
      !(op === "eq" && isErrorCode(String(value))),
  )?.key;
}

function attributeSteps(query: Query) {
  if (query.kind !== "funnel") return [];
  return query.steps.flatMap(({ condition }) =>
    condition.type === "attribute" && condition.path.startsWith(ATTRIBUTE_PREFIX)
      ? [{ ...condition, key: condition.path.slice(ATTRIBUTE_PREFIX.length) }]
      : [],
  );
}
