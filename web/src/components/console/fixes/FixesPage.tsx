import { buttonVariants } from "@ratel/design-system/button-variants";
import { Callout, EmptyState } from "@ratel/design-system/states";
import Link from "next/link";
import type { FixStageView } from "@/lib/agents/fix-requests/view";
import { APP_NAME } from "@/lib/platform/app-config";
import type { EvalBadge } from "@/lib/views/eval-gate/types";
import type { ArchivedFix } from "@/lib/views/fixes/archived";
import { possibleTotal } from "@/lib/views/fixes/hallucination-fixes";
import type { ReleaseMark } from "@/lib/views/fixes/release";
import type { FixShipped } from "@/lib/views/fixes/shipped";
import type { FixesModel, FixSource } from "@/lib/views/fixes/types";
import { analysisPending, type SectionProgress } from "@/lib/views/freshness/model";
import { ArchivedFixes } from "./ArchivedFixes";
import { FixesList } from "./FixesList";
import type { FixReview } from "./FixReview";
import { SavingsSummary } from "./SavingsSummary";

/**
 * Fixes (DESIGN.md, One question per page): what should I change? A review
 * queue: how many fixes wait and the filters, then the fixes a test on past
 * runs measured, then the ones not tested yet, and the Panel. What the fixes
 * would save follows the list. The route draws the header (`FIXES_PAGE_HEADER`) outside its
 * Suspense; this file draws the body.
 */

export const FIXES_DESCRIPTION = "Changes that would make your agent find and finish more.";

/**
 * This page's header in the redesign's type (Gian's PageHeader): the title at -0.01em, the line
 * under it at the `text-ui` size in `fg-subtle`. Scoped here: the shared PageHeader keeps its defaults.
 */
export const FIXES_HEADER =
  "[&_h1]:tracking-[-0.01em] [&>p]:-mt-1.5 [&>p]:text-ui [&>p]:text-fg-subtle";

/** The header's static words, drawn by the route (and the Improvements redirect) at once. */
export const FIXES_PAGE_HEADER = {
  className: FIXES_HEADER,
  title: "Need you",
  description: FIXES_DESCRIPTION,
} as const;

const SOURCE_WORDS: Record<FixSource, string> = {
  rewrite: "description rewrites",
  craft: "changes drafted from your tasks",
  issue: "issues from Agent health",
  intent: "skills for your intents",
  session: "session issues",
  ability: "tools people ask for",
  hallucination: "changes that stop hallucinations",
  prompt: "prompt edits",
};

/** The page's body, inside the route's `PageBody`: its header is drawn before any read. */
export function FixesBody({
  projectId,
  model,
  now,
  evalBadges = null,
  shipped = null,
  taskSimulations = false,
  progress = null,
  archived = null,
  releases = [],
  requests = null,
  review = null,
}: {
  projectId: string;
  model: FixesModel;
  now: string;
  /** Each fix's eval gate badge; null shows no eval column. */
  evalBadges?: Readonly<Record<string, EvalBadge>> | null;
  /** Each shipped fix's newest shipment; null when none. */
  shipped?: Readonly<Record<string, FixShipped>> | null;
  /** Each fix's tasks link to their simulations. */
  taskSimulations?: boolean;
  /** Where the jobs that find fixes stand; null reads as idle. */
  progress?: SectionProgress | null;
  /** The archived fixes with "Unarchive" (`sessionIssues`); null when the switch is off: nothing of archiving shows. */
  archived?: readonly ArchivedFix[] | null;
  /** The project's releases, oldest first, for the release filter; empty shows none. */
  releases?: readonly ReleaseMark[];
  /** Each fix's stage and requests (`fixRequests`); null when the switch is off. */
  requests?: Readonly<Record<string, FixStageView>> | null;
  /** The panel's example-first view (`fixRequests`, RTL-2306); null when the switch is off. */
  review?: FixReview | null;
}) {
  const root = `/project/${encodeURIComponent(projectId)}`;
  const empty = model.open.length === 0 && model.applied.length === 0;
  const working = analysisPending(progress);
  return (
    <>
      {model.failed.length > 0 ? (
        <Callout tone="warning" title="Some fixes couldn't be loaded">
          {`The ${listOf(model.failed.map((source) => SOURCE_WORDS[source]))} didn't load, so they are missing below. Reload the page to try again.`}
        </Callout>
      ) : null}
      {empty && working ? (
        <div className="rounded-lg border border-line bg-raised">
          <EmptyState
            working
            title="Looking for fixes"
            description={`${APP_NAME} is reading your latest runs for changes worth making. Fixes show up here when it finishes, and this page updates on its own.`}
          />
        </div>
      ) : empty ? (
        <div className="rounded-lg border border-line bg-raised">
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
          />
        </div>
      ) : (
        <>
          <FixesList
            model={model}
            now={now}
            evalBadges={evalBadges}
            shipped={shipped}
            taskSimulations={taskSimulations}
            archive={archived !== null}
            releases={releases}
            requests={requests}
            review={review}
          />
          <SavingsSummary
            savings={model.stats.savings}
            hallucinations={possibleTotal(model.open)}
          />
        </>
      )}
      {archived ? <ArchivedFixes projectId={projectId} archived={archived} now={now} /> : null}
    </>
  );
}

function listOf(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
