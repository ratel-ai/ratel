import { z } from "zod";
import { loadFixStages } from "@/lib/agents/fix-requests/view";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { getLogger } from "@/lib/platform/logger";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { getTraceSpansWithTruncation } from "@/lib/synthesis/traces/queries";
import { stepKind, stepTitle } from "@/lib/synthesis/traces/v2/span-kind";
import { buildTraceWaterfall } from "@/lib/synthesis/traces/waterfall";
import { previewWindow } from "@/lib/views/alerts/domain";
import { conditionText } from "@/lib/views/alerts/format";
import { parseRule } from "@/lib/views/alerts/parse-rule";
import { loadAlertPreview } from "@/lib/views/alerts/preview";
import { loadWidget } from "@/lib/views/dashboards/data";
import { parseWidget } from "@/lib/views/dashboards/parse-widget";
import { resolveWidgetRange } from "@/lib/views/dashboards/range";
import { evalsEnabledForProject } from "@/lib/views/evals/gate";
import { loadEvalPage, loadRunPage } from "@/lib/views/evals/pages-load";
import { runHref } from "@/lib/views/evals/paths";
import { fixRequestsEnabled } from "@/lib/views/fix-requests/gate";
import { fixTestExample } from "@/lib/views/fix-tests/example";
import { liveExampleDeps } from "@/lib/views/fix-tests/wiring";
import { isHallucinationFix } from "@/lib/views/fixes/hallucination-fixes";
import { loadFixes } from "@/lib/views/fixes/load";
import type { EvidenceRun } from "@/lib/views/home/card-evidence";
import { loadRecords } from "@/lib/views/traces/records-route";
import { type CardEvidenceReads, fixExample } from "./evidence";

/**
 * The reads of a card's evidence on the project's data: each one is the read of the page that
 * shows the thing in full (a dashboard's widget, the Traces list, an eval's run), so a card and
 * that page never disagree. Server only.
 */

const logger = getLogger("agents/card-evidence");

/** A chart of a card covers the days that a new dashboard opens on. */
const CHART_RANGE = "7d";

/** Only a signed-in member reads this: captured text shows, as on the trace pages. */
const CONTENT = "allowed";

const definitionSchema = z.object({ title: z.unknown(), query: z.unknown(), chart: z.unknown() });

export const cardEvidenceReads: CardEvidenceReads = {
  async chart(projectId, definition) {
    const drawn = definitionSchema.safeParse(definition);
    // What else a draft carries (its place on a dashboard) is not the widget's.
    const parsed = drawn.success ? parseWidget(drawn.data) : null;
    if (!parsed?.ok) return null;
    const { since, until, ...range } = resolveWidgetRange({ range: CHART_RANGE }, new Date());
    const result = await loadWidget(projectId, parsed.widget, {
      since,
      until,
      filter: {},
      content: CONTENT,
    });
    if (!result || result.kind === "refused") return null;
    return { kind: "chart", widget: parsed.widget, result, range };
  },

  async fix(projectId, fixId) {
    const organization = await getOrganizationByProjectId(projectId);
    if (!organization) return null;
    const { open } = await loadFixes({
      projectId,
      organization,
      topics: false,
      hallucinations: isHallucinationFix(fixId),
    });
    return open.find((fix) => fix.id === fixId || fix.aliases.includes(fixId)) ?? null;
  },

  async runs(projectId, traceIds) {
    const organization = await getOrganizationByProjectId(projectId);
    if (!organization) return [];
    const records = await loadRecords(
      { projectId, organizationId: organization.id },
      { kind: "trace", ids: [...traceIds] },
    );
    if (records.kind !== "trace") return [];
    return records.rows.map(
      (row): EvidenceRun => ({
        traceId: row.id,
        title: row.title,
        startedAt: row.startedAt,
        durationMs: row.durationMs,
        costUsd: row.unpricedCalls ? null : row.costUsd,
        failed: row.status === "failed",
        errors: row.errorCount,
        incomplete: row.status === "incomplete",
      }),
    );
  },

  async steps(projectId, traceId) {
    const { spans } = await withStatementTimeout(
      (db) => getTraceSpansWithTruncation(projectId, traceId, db),
      { operation: "card_evidence_run" },
    );
    return buildTraceWaterfall(spans).rows.map(({ span, depth, offsetRatio, durationRatio }) => ({
      id: span.spanId,
      name: stepTitle(span),
      kind: stepKind(span),
      failed: span.statusCode === 2,
      depth,
      durationMs: span.durationMs,
      offsetRatio,
      durationRatio,
    }));
  },

  async eval(projectId, evalId, runId) {
    if (!(await evalsEnabledForProject(projectId))) return null;
    const id = runId ?? (await loadEvalPage(projectId, evalId))?.model.runs[0]?.runId;
    const page = id ? await loadRunPage(projectId, evalId, id) : null;
    if (!page) return null;
    const { model, evalName } = page;
    const trials = Object.values(model.counts).reduce((sum, count) => sum + count, 0);
    return {
      kind: "eval",
      name: evalName,
      href: runHref(projectId, evalId, model.runId),
      at: model.at,
      running: model.state === "running",
      score: model.score,
      counts: model.counts,
      unit: trials > model.rows.length ? "trial" : "case",
      scorers: model.scorers.map(({ name }) => {
        const cells = model.rows
          .flatMap((row) => row.cells)
          .flatMap((cell) => cell.scorers[name] ?? []);
        return {
          name,
          pass: cells.reduce((sum, cell) => sum + cell.pass, 0),
          rated: cells.reduce((sum, cell) => sum + cell.rated, 0),
        };
      }),
    };
  },

  async alert(projectId, alert) {
    const parsed = await parseRule(alert, { project: projectId, content: CONTENT });
    if (!parsed.ok) return null;
    const { name, query, windowMinutes, threshold } = parsed.draft;
    const now = new Date();
    const { since, until } = previewWindow(now);
    const preview = query.form
      ? await loadAlertPreview(projectId, query, windowMinutes, CONTENT, now)
      : null;
    return {
      kind: "alert",
      name,
      rule: conditionText({ query }, parsed.draft),
      threshold,
      below: parsed.draft.operator === "below",
      windowMinutes,
      chart:
        query.form && preview?.kind === "metric"
          ? {
              form: query.form,
              result: preview,
              since: since.toISOString(),
              until: until.toISOString(),
            }
          : null,
    };
  },
};

/**
 * The same reads for a member of a project. They also see the example of a tested fix, behind the
 * switch of the fix's panel, which shows it in full.
 */
export function cardEvidenceReadsFor(
  scope: { organization: { id: string }; user: { externalId: string } } | null,
): CardEvidenceReads {
  if (!scope) return cardEvidenceReads;
  return {
    ...cardEvidenceReads,
    async example(projectId, fix) {
      const subject = {
        organizationId: scope.organization.id,
        projectId,
        actor: scope.user.externalId,
      };
      try {
        return await fixExample(projectId, fix, {
          enabled: () => fixRequestsEnabled(subject),
          test: async () => (await loadFixStages(projectId, [fix]))[fix.id]?.test ?? null,
          example: (id, test) => fixTestExample(id, test, liveExampleDeps()),
        });
      } catch (err) {
        logger.warn({ err, project_id: projectId, fix_id: fix.id }, "card_evidence_example_failed");
        return null;
      }
    },
  };
}
