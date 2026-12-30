import { z } from "zod";
import { isOneLine, ONE_LINE_PROBLEM } from "@/lib/contracts/json-text";
import { type MetricForm, parseQuery } from "@/lib/contracts/query";
import { compileRql, type RqlContentAccess, type RqlErrorCode } from "@/lib/synthesis/rql/compile";
import {
  ALERT_OPERATORS,
  ALERT_WINDOWS,
  type AlertDraft,
  type AlertQuery,
  MAX_ALERT_NAME,
  MAX_PINNED_DASHBOARDS,
} from "@/lib/views/alerts/types";
import { formQuery, isFormText } from "@/lib/views/dashboards/metric-rql";
import { formOf } from "@/lib/views/dashboards/widget";

const draftShape = z
  .object({
    name: z.string().trim(),
    query: z.unknown(),
    operator: z.enum(ALERT_OPERATORS),
    threshold: z.number().finite().nonnegative(),
    windowMinutes: z.literal(ALERT_WINDOWS),
    destinationIds: z.array(z.guid()).max(100).default([]),
    // Absent: an update keeps the pins.
    dashboardIds: z.array(z.guid()).max(MAX_PINNED_DASHBOARDS).optional(),
  })
  .strict();

export type ParsedRule = { ok: true; draft: AlertDraft } | ({ ok: false } & RuleProblem);

/** Why a rule is refused. `code` is the code of RQL, when RQL refused its text. */
export interface RuleProblem {
  error: string;
  code?: RqlErrorCode;
}

const NUMERIC_TYPES: readonly string[] = ["number", "integer"];

/**
 * A rule from outside: its shape, then the query under the same rules as a widget's. RQL text is
 * compiled here too: it must give one row with one number. `now` is when the text is compiled, and
 * the parse time counts against `project`.
 */
export async function parseRule(
  raw: unknown,
  {
    content,
    now = new Date(),
    project,
  }: {
    /** What the person or the key that saves the rule may read of captured text. */
    content: RqlContentAccess;
    now?: Date;
    project?: string;
  },
): Promise<ParsedRule> {
  const parsed = draftShape.safeParse(raw);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    if (field === "threshold")
      return { ok: false, error: "The threshold is a number of 0 or more." };
    if (field === "dashboardIds")
      return {
        ok: false,
        error: `An alert can pin ${MAX_PINNED_DASHBOARDS} dashboards, each by its id.`,
      };
    return { ok: false, error: "The alert settings are invalid." };
  }
  const { name, query: rawQuery, ...condition } = parsed.data;
  if (!name) return { ok: false, error: "Give the alert a name." };
  if (name.length > MAX_ALERT_NAME)
    return { ok: false, error: `An alert name can have ${MAX_ALERT_NAME} characters.` };
  if (!isOneLine(name)) return { ok: false, error: ONE_LINE_PROBLEM };
  const parsedQuery = parseAlertQuery(rawQuery);
  if (!parsedQuery.ok) return parsedQuery;
  const problem = await sqlAlertProblem(parsedQuery.query.text, { now, content, project });
  if (problem) return { ok: false, ...problem };
  return { ok: true, draft: { ...condition, name, query: parsedQuery.query } };
}

/**
 * The query alone: a rule's, or the one a new alert starts from. An ungrouped metric (what an older
 * rule stored, or what a caller gives) is RQL with the form's selection. A selection whose text is
 * not its own any more is dropped: the text is Custom.
 */
export function parseAlertQuery(
  raw: unknown,
): { ok: true; query: AlertQuery } | { ok: false; error: string } {
  const parsed = parseQuery(raw);
  if (!parsed.ok) return parsed;
  const { query } = parsed;
  if (query.kind !== "sql" && query.kind !== "metric")
    return { ok: false, error: `An alert compares one number: a ${query.kind} has none.` };
  const form = query.kind === "metric" ? formOf(query) : query.form;
  if (form && form.dimensions.length > 0)
    return { ok: false, error: "An alert cannot be grouped: it compares one number." };
  if (query.kind === "metric") return { ok: true, query: alertFormQuery(formOf(query)) };
  if (!query.form || isFormText(query, ALERT_CHART)) return { ok: true, query };
  const { form: _, ...text } = query;
  return { ok: true, query: text };
}

/** An alert's text is written for one number. */
export const ALERT_CHART = "number" as const;

/** The query of kind sql of an alert's selection: its text gives one row with one number. */
export function alertFormQuery(form: MetricForm): AlertQuery {
  return formQuery(form, ALERT_CHART, form.bucket ?? "hour");
}

/** A rule's query as it is stored, under the same contract; null with the reason when it fails. */
export function storedQuery(
  raw: unknown,
): { query: AlertQuery; problem: null } | { query: null; problem: string } {
  const parsed = parseAlertQuery(raw);
  return parsed.ok
    ? { query: parsed.query, problem: null }
    : { query: null, problem: parsed.error };
}

/**
 * Why RQL text cannot be an alert, or null: it does not compile, or it can give another shape than
 * one row with one number. The same check runs on the result at each evaluation.
 */
export async function sqlAlertProblem(
  text: string,
  { now, content, project }: { now: Date; content: RqlContentAccess; project?: string },
): Promise<RuleProblem | null> {
  // The shape alone: each run checks the project's indexed properties again.
  const compiled = await compileRql(text, {
    now,
    content,
    properties: "any",
    ...(project ? { project } : {}),
  });
  if (!compiled.ok) {
    const { code, message, fix } = compiled.error;
    return { error: `${message} Fix: ${fix}`, code };
  }
  const { columns, oneRow } = compiled;
  if (columns.length !== 1)
    return {
      error: `An alert compares one number: the query gives ${columns.length} columns. Select one aggregate, for example count(*).`,
    };
  if (!NUMERIC_TYPES.includes(columns[0].type))
    return {
      error: `An alert compares one number: the column ${columns[0].name} is ${columns[0].type}. Select a number, for example count(*).`,
    };
  if (!oneRow)
    return {
      error:
        "An alert compares one number: the query can give many rows. Remove the GROUP BY, and select an aggregate such as count(*) or avg(...).",
    };
  return null;
}
