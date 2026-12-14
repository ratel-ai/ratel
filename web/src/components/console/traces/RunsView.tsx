"use client";

import { Button, IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ratel/design-system/menu";
import { usePeek } from "@ratel/design-system/panel";
import { Pending } from "@ratel/design-system/pending";
import { DIMMING_REGION } from "@ratel/design-system/pending-reach";
import { Callout } from "@ratel/design-system/states";
import type { SortDirection } from "@ratel/design-system/table-model";
import { Check, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { MiniVolume } from "@/components/console/traces-sessions/MiniVolume";
import {
  SummaryCard,
  SummaryFigure,
  SummaryNumbers,
} from "@/components/console/traces-sessions/TabSummary";
import type { ReadProfile } from "@/lib/readings/trace-signals/project-profile";
import type { RangePreset } from "@/lib/synthesis/dashboard";
import type { TraceFacets, TraceFacetValue } from "@/lib/synthesis/traces/queries";
import {
  withCursor,
  withoutCursor,
  withoutFilters,
  withRangePreset,
  withViewParam,
} from "@/lib/synthesis/traces/v2/filters";
import { TURN_NOUN } from "@/lib/synthesis/traces/v2/run-noun";
import {
  compareHref,
  compareSelection,
  type RunRow,
  type RunStat,
  toggleCompare,
  withCompareSelection,
} from "@/lib/synthesis/traces/v2/runs";
import {
  type VolumeModel,
  withDefaultRange,
  withSelectedDays,
} from "@/lib/synthesis/traces/v2/volume";
import { useTraceNavigation } from "./navigation";
import { type LoadRunSummary, RunPanel } from "./RunPanel";
import { CompareBar, ListFooter, type RunSort, RunsTable } from "./RunsTable";
import { fetchRunSummary } from "./run-summary-client";
import { TraceFilterBar } from "./TraceFilterBar";
import { TracesEmpty, type TracesEmptyKind } from "./TracesEmpty";
import { isToday, ListTimeWindowMenu, type TimeWindow } from "./TracesHeader";
import { TracesTabLayout } from "./TracesTabLayout";

/** A calibration running in this window, in plain words (DESIGN.md, Glossary: arm is "variant"). */
export interface RunningExperiment {
  name: string;
  description: string;
  href: string;
}

export interface RunsViewProps {
  projectId: string;
  /** The header's right side: Explore. */
  actions?: ReactNode;
  /** The exact instants of a window from a link, said beside the time window. */
  rangeNote?: ReactNode;
  /** The request time, so relative times render the same on server and client. */
  now: string;
  timeWindow: TimeWindow;
  rows: readonly RunRow[];
  /** Null when the window's numbers could not be read: the list still works. */
  stats: readonly RunStat[] | null;
  /** Null with `stats`: both come from the one aggregate read. */
  volume: VolumeModel | null;
  /** The page's tools and asks could not be read: rows show their run names and no tools. */
  detailsUnavailable?: boolean;
  facets: Pick<
    TraceFacets,
    "model" | "tool" | "service" | "environment" | "experiment" | "arm" | "name"
  > &
    /** The window's releases and commits, newest first: the rollup bar's Release and Commit filters (RAT-2217). */
    Partial<Record<"release" | "commit", readonly TraceFacetValue[]>>;
  /** `rollup` (RC-506): the property bar on the trace rollup. */
  filterTab?: "runs" | "rollup";
  /** `cloud-project-entities`: the rollup bar offers the Agent and MCP server filters (RC-790). */
  entities?: boolean;
  sort: { id: RunSort; direction: SortDirection };
  /** The next page's cursor, or null on the last page. */
  nextCursor: string | null;
  /** Whether this is a later page (a cursor is set). */
  paged: boolean;
  /** Why the list is empty, or null when it has runs. */
  empty: TracesEmptyKind | null;
  /** The project has a usable API key: the "no-telemetry" state then sends the first trace. */
  hasApiKey?: boolean;
  /** What content the traces hold (ADR-0020), for the Run panel's copy; null keeps today's. */
  profile?: ReadProfile | null;
  latestRunAt: string | null;
  /** A wider preset to offer when nothing is in the window. */
  widerPreset: { id: RangePreset; label: string } | null;
  experiment: RunningExperiment | null;
  /** Loads a run for the Panel; the summary route unless a test stubs it. */
  loadSummary?: LoadRunSummary;
}

const TRACE_COLUMNS_PARAM = "columns";

/**
 * Traces, Runs tab (v2): "What happened in my agent's runs?" One filter row
 * scopes everything under it: the key numbers, runs over time, and the list.
 * A row opens the run in a Panel; two picked runs open the compare page.
 */
export function RunsView(props: RunsViewProps) {
  const { projectId, now, timeWindow, rows, stats, volume, facets, sort, empty } = props;
  const { pathname, search, pending, go, refresh, replaceView } = useTraceNavigation();
  const peek = usePeek();
  const noun = TURN_NOUN;
  const tracesPath = `/project/${encodeURIComponent(projectId)}/traces`;
  const picked = compareSelection(search);
  const params = new URLSearchParams(search);
  const hasExperiments = rows.some((row) => row.experiment || row.variant);
  const showExperiment = hasExperiments && params.get(TRACE_COLUMNS_PARAM) === "experiment";
  const listSearch = withoutCursor(search);
  // The full trace carries the list's query, page included, so its crumb
  // returns to this exact view.
  const detailSearch = searchWithout(search, "peek");
  const traceHref = (id: string) => `${tracesPath}/${encodeURIComponent(id)}${detailSearch}`;
  const showFilterBar = empty === null || empty === "filtered" || empty === "outside-window";

  const filterBar = showFilterBar ? (
    <TraceFilterBar
      tab={props.filterTab ?? "runs"}
      entities={props.entities}
      search={search}
      pending={pending}
      facets={facets}
      onSearchChange={go}
      end={
        hasExperiments ? (
          <Menu>
            <MenuTrigger
              render={
                <IconButton label="View options" size="icon-sm" icon={<SlidersHorizontal />} />
              }
            />
            <MenuContent align="end">
              <MenuItem
                icon={showExperiment ? <Check /> : <span aria-hidden className="size-4" />}
                onClick={() =>
                  replaceView(
                    withViewParam(
                      search,
                      TRACE_COLUMNS_PARAM,
                      showExperiment ? null : "experiment",
                    ),
                  )
                }
              >
                Show experiment column
              </MenuItem>
            </MenuContent>
          </Menu>
        ) : null
      }
    />
  ) : null;

  // RC-752, RTL-25: the same summary card as the other tabs: the time window and the numbers
  // left of the volume chart. It stays when the window is empty, so the window can still change.
  const summary = showFilterBar ? (
    // The numbers dim with the list while the next window or filter loads.
    <div className={DIMMING_REGION} aria-busy={pending || undefined}>
      <Pending when={pending} reach="region" />
      <SummaryCard
        label={`${noun.many} summary`}
        tab="turns"
        time={
          <>
            <ListTimeWindowMenu timeWindow={timeWindow} onSearchChange={go} />
            {props.rangeNote ? (
              <span className="text-xs text-fg-subtle" data-range-note>
                {props.rangeNote}
              </span>
            ) : null}
            {timeWindow.preset === "custom" && !isToday(timeWindow) ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => go((current) => withDefaultRange(current))}
              >
                Reset range
              </Button>
            ) : null}
          </>
        }
        numbers={
          stats ? (
            <SummaryNumbers
              figures={stats.map((stat, index) => (
                <SummaryFigure
                  key={stat.id}
                  label={stat.label}
                  value={stat.value}
                  hint={stat.hint}
                  danger={stat.tone === "danger"}
                  lead={index === 0}
                />
              ))}
            />
          ) : (
            // A failed read says so in place; the rest of the page still works (DESIGN.md, Errors).
            <div
              role="alert"
              className="flex flex-col items-start gap-2"
              data-summary-state="unavailable"
            >
              <p className="text-ui font-medium text-danger">These numbers did not load</p>
              <p className="text-ui text-fg-subtle">
                Reading this window took too long. The list below still works.
              </p>
              <Button variant="secondary" size="sm" onClick={refresh}>
                Try again
              </Button>
            </div>
          )
        }
        chart={
          stats && volume ? (
            <MiniVolume
              model={volume}
              unit={noun.lowerMany}
              errorLabel="failed"
              className="min-w-60"
              onSelectDays={(days) => go((current) => withSelectedDays(current, days))}
            />
          ) : null
        }
      />
    </div>
  ) : null;

  return (
    <TracesTabLayout
      projectId={projectId}
      search={search}
      explore={props.actions}
      notice={
        props.experiment ? (
          <Callout
            title={`Experiment ${props.experiment.name} is running`}
            action={
              <Link
                href={props.experiment.href}
                className="text-ui font-medium text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg-subtle"
              >
                View results
              </Link>
            }
          >
            {props.experiment.description}
          </Callout>
        ) : null
      }
      summary={summary}
      filters={filterBar}
      after={
        <RunPanel
          projectId={projectId}
          openId={peek.id}
          rows={rows}
          now={now}
          traceHref={traceHref}
          loadSummary={props.loadSummary ?? fetchRunSummary}
          onOpen={peek.open}
          onClose={peek.close}
          profile={props.profile ?? null}
        />
      }
    >
      {empty ? (
        <div className="rounded-lg border border-line bg-raised">
          <TracesEmpty
            kind={empty}
            unit="runs"
            projectId={projectId}
            hasApiKey={props.hasApiKey}
            latestAt={props.latestRunAt}
            onClearFilters={() =>
              go((current) => {
                const cleared = withoutFilters("runs", current);
                return props.entities
                  ? withoutFilters("rollup", cleared, { entities: true })
                  : cleared;
              })
            }
            onWiden={
              props.widerPreset
                ? {
                    label: `Show ${props.widerPreset.label.toLowerCase()}`,
                    run: () => go((current) => withRangePreset(current, props.widerPreset!.id)),
                  }
                : undefined
            }
          />
        </div>
      ) : (
        <section
          aria-label={noun.many}
          className={cn("flex flex-col gap-3", DIMMING_REGION)}
          aria-busy={pending || undefined}
        >
          <Pending when={pending} reach="region" />
          {props.detailsUnavailable ? (
            <p role="status" className="flex min-h-8 items-center gap-2 text-ui text-fg-muted">
              Tools and asks did not load for these {noun.lowerMany}.
              <Button variant="ghost" size="sm" onClick={refresh}>
                Try again
              </Button>
            </p>
          ) : null}
          <RunsTable
            rows={rows}
            now={now}
            pathname={pathname}
            search={search}
            sort={sort}
            showExperiment={showExperiment}
            openId={peek.id}
            onOpen={(row) => peek.open(row.id)}
            picked={picked}
            onTogglePick={(id) =>
              replaceView(withCompareSelection(search, toggleCompare(picked, id)))
            }
          />
          <ListFooter
            count={rows.length}
            noun={noun.lower}
            nextHref={
              props.nextCursor !== null
                ? `${pathname}${withCursor(search, props.nextCursor)}`
                : null
            }
            firstHref={props.paged ? `${pathname}${listSearch}` : null}
          />
        </section>
      )}
      <CompareBar
        picked={picked}
        href={compareHref(tracesPath, search, picked)}
        onClear={() => replaceView(withCompareSelection(search, []))}
      />
    </TracesTabLayout>
  );
}

function searchWithout(search: string, name: string): string {
  const params = new URLSearchParams(search);
  params.delete(name);
  const text = params.toString();
  return text ? `?${text}` : "";
}
