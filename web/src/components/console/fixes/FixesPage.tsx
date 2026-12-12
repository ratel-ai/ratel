import { buttonVariants } from "@ratel/design-system/button-variants";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { type StatProps, StatRow } from "@ratel/design-system/stat-row";
import { Callout, EmptyState } from "@ratel/design-system/states";
import Link from "next/link";
import { AnalysisStatus } from "@/components/console/freshness/AnalysisStatus";
import { improvementsCrumbs } from "@/lib/console/crumbs";
import { APP_NAME } from "@/lib/platform/app-config";
import type { EvalBadge } from "@/lib/views/eval-gate/types";
import type { ArchivedFix } from "@/lib/views/fixes/archived";
import { FIX_GROUP_TITLES, groupAnchor, groupFixes } from "@/lib/views/fixes/groups";
import type { FixShipped } from "@/lib/views/fixes/shipped";
import type { FixesModel, FixSource } from "@/lib/views/fixes/types";
import { analysisPending, type SectionProgress } from "@/lib/views/freshness/model";
import { compactCount } from "@/lib/views/home/overview-model";
import { ArchivedFixes } from "./ArchivedFixes";
import { EvidenceLegend, EvidenceMeter } from "./FixCells";
import { FixesList } from "./FixesList";
import { FIX_GROUP_ICONS } from "./kind-icons";
import { SavingsSummary } from "./SavingsSummary";

/**
 * Fixes (DESIGN.md, One question per page): what should I change? The
 * numbers lead, as marks: the open fixes by what you do, their evidence in
 * color, the issues they resolve and the savings. Then one
 * table per thing you do, and the Panel.
 */

export const FIXES_DESCRIPTION = "Changes that would make your agent find and finish more.";

const SOURCE_WORDS: Record<FixSource, string> = {
  rewrite: "description rewrites",
  craft: "changes drafted from your tasks",
  issue: "issues from Agent health",
  intent: "skills for your intents",
  session: "session issues",
};

export function FixesPage({
  projectId,
  model,
  now,
  evalBadges = null,
  shipped = null,
  taskSimulations = false,
  progress = null,
  archived = null,
}: {
  projectId: string;
  model: FixesModel;
  now: string;
  /** Each fix's eval gate badge; null when `evalGate` is off. */
  evalBadges?: Readonly<Record<string, EvalBadge>> | null;
  /** Each shipped fix's newest shipment; null when none. */
  shipped?: Readonly<Record<string, FixShipped>> | null;
  /** Each fix's tasks link to their simulations; `evalGate`. */
  taskSimulations?: boolean;
  /** Where the jobs that find fixes stand; null reads as idle. */
  progress?: SectionProgress | null;
  /** The archived fixes with "Unarchive" (`issueArchive`); null when the switch is off: nothing of archiving shows. */
  archived?: readonly ArchivedFix[] | null;
}) {
  const root = `/project/${encodeURIComponent(projectId)}`;
  const empty = model.open.length === 0 && model.applied.length === 0;
  const working = analysisPending(progress);
  return (
    <Page>
      <PageHeader
        title="Fixes"
        crumbs={improvementsCrumbs(projectId)}
        description={FIXES_DESCRIPTION}
        actions={<AnalysisStatus projectId={projectId} section="fixes" initial={progress} />}
      />
      <PageBody wide>
        {model.failed.length > 0 ? (
          <Callout tone="warning" title="Some fixes couldn't be loaded">
            {`The ${listOf(model.failed.map((source) => SOURCE_WORDS[source]))} didn't load, so they are missing below. Reload the page to try again.`}
          </Callout>
        ) : null}
        {empty && working ? (
          <div className="rounded-lg border border-line">
            <EmptyState
              working
              title="Looking for fixes"
              description={`${APP_NAME} is reading your latest runs for changes worth making. Fixes show up here when it finishes, and this page updates on its own.`}
            />
          </div>
        ) : empty ? (
          <div className="rounded-lg border border-line">
            <EmptyState
              emblem
              title="No fixes yet"
              description={
                model.rewritesOn
                  ? "Fixes appear when Agent health finds an issue with a clear change, when your tasks show steps to merge or retire, or when an analysis of your searches drafts a rewrite."
                  : "Fixes appear when Agent health finds an issue with a clear change, or when your tasks show steps to merge or retire."
              }
              action={
                <Link href={`${root}/health`} className={buttonVariants({ variant: "secondary" })}>
                  Open Agent health
                </Link>
              }
              secondary={
                model.rewritesOn ? (
                  <Link
                    href={`${root}/quality`}
                    className="rounded-md text-ui text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    Analyse searches on Quality
                  </Link>
                ) : null
              }
            />
          </div>
        ) : (
          <>
            <StatRow stats={fixStatProps(model, root)} />
            <SavingsSummary savings={model.stats.savings} />
            <FixesList
              model={model}
              now={now}
              evalBadges={evalBadges}
              shipped={shipped}
              taskSimulations={taskSimulations}
              archive={archived !== null}
            />
          </>
        )}
        {archived ? <ArchivedFixes projectId={projectId} archived={archived} now={now} /> : null}
      </PageBody>
    </Page>
  );
}

/**
 * The numbers, each with a mark: the open fixes with a jump to each table,
 * how many stand on strong evidence (every strength as pixels), the issues
 * they resolve. The savings follow in their own table.
 */
function issuesHint(model: FixesModel, root: string): Pick<StatProps, "hint" | "href"> {
  const fromSessions = model.open.some(
    (fix) =>
      (fix.source === "session" && fix.issues.length === 0) ||
      fix.issues.some((issue) => issue.href.includes("/health/session-issues")),
  );
  const fromHealth = model.open.some((fix) =>
    fix.issues.some((issue) => !issue.href.includes("/health/session-issues")),
  );
  if (fromSessions && !fromHealth)
    return { hint: "On Session issues", href: `${root}/health/session-issues` };
  if (fromSessions && fromHealth)
    return { hint: "On Agent health and Session issues", href: `${root}/health` };
  return { hint: "On Agent health", href: `${root}/health` };
}

export function fixStatProps(model: FixesModel, root: string): StatProps[] {
  const { stats } = model;
  const out: StatProps[] = [
    { label: "Open fixes", value: compactCount(stats.open), trend: <GroupMarks model={model} /> },
    {
      label: "Strong evidence",
      value: compactCount(stats.evidence.strong),
      trend: <EvidenceMeter counts={stats.evidence} />,
      hint: <EvidenceLegend counts={stats.evidence} skip="strong" />,
    },
    {
      label: "Issues they resolve",
      value: compactCount(stats.issues),
      // Where those issues are listed: Agent health's own, Session issues', or both.
      ...issuesHint(model, root),
    },
  ];
  return out;
}

/** The open fixes by what you do: each table's mark and count, a jump to the table. */
function GroupMarks({ model }: { model: FixesModel }) {
  const groups = groupFixes(model.open);
  if (groups.length === 0) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {groups.map(({ group, fixes }) => {
        const Icon = FIX_GROUP_ICONS[group];
        return (
          <a
            key={group}
            href={`#${groupAnchor(group)}`}
            className="inline-flex items-center gap-1 rounded-md text-xs text-fg-muted tabular-nums outline-none transition-colors duration-120 hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
          >
            <Icon aria-hidden strokeWidth={1.5} className="size-3.5" />
            {fixes.length}
            <span className="sr-only"> {FIX_GROUP_TITLES[group].toLowerCase()}</span>
          </a>
        );
      })}
    </span>
  );
}

function listOf(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Without a database there is nothing to read; said in the page's own frame. */
export function FixesNoDatabase() {
  return (
    <Page>
      <PageHeader title="Fixes" description={FIXES_DESCRIPTION} />
      <PageBody>
        <Callout tone="warning" title="No database connected yet">
          Fixes become available once setup finishes.
        </Callout>
      </PageBody>
    </Page>
  );
}
