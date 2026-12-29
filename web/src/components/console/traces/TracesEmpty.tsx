"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { EmptyState } from "@ratel/design-system/states";
import { CalendarRange, SearchX } from "lucide-react";
import { ApiKeyCta, FirstTraceLink } from "@/components/console/settings/ApiKeyCta";
import { TRACES_DOCS } from "@/lib/console/docs-links";
import { formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import { TURN_NOUN } from "@/lib/synthesis/traces/v2/run-noun";

export type TracesEmptyKind = "no-telemetry" | "events-only" | "outside-window" | "filtered";

const NOUN = { runs: "runs", spans: "spans", logs: "logs", sessions: "sessions" } as const;
/** How "nothing in this window" names the latest record: a session by its last activity (RTL-25). */
const LATEST_VERB: Readonly<Record<keyof typeof NOUN, string>> = {
  runs: "started",
  spans: "started",
  logs: "started",
  sessions: "was last active",
};

/**
 * Every way a Traces list can be empty (DESIGN.md, Empty states): nothing
 * sent yet, events but no traces, nothing in this window, or nothing matching
 * the filters. Each says what to do next, with one action. Nothing sent yet
 * asks for a key only when the project has none; with one, the action is
 * sending the first trace.
 */
export function TracesEmpty({
  kind,
  unit,
  projectId,
  hasApiKey = false,
  latestAt,
  atHistoryStart = false,
  onClearFilters,
  onWiden,
}: {
  kind: TracesEmptyKind;
  unit: keyof typeof NOUN;
  projectId: string;
  /** The project has a usable key (`hasUsableApiKey`), read for "no-telemetry". */
  hasApiKey?: boolean;
  /** The newest retained record, for "nothing in this window". */
  latestAt?: string | null;
  /** The window already goes back to the start of the organization's history. */
  atHistoryStart?: boolean;
  onClearFilters?: () => void;
  /** Widen the window, when a wider preset exists. */
  onWiden?: { label: string; run: () => void };
}) {
  const runNoun = TURN_NOUN;
  const noun = unit === "runs" ? runNoun.lowerMany : NOUN[unit];
  const docs = (
    <a
      href={TRACES_DOCS}
      target="_blank"
      rel="noreferrer"
      className={buttonVariants({ variant: "ghost" })}
    >
      Read the docs
    </a>
  );
  switch (kind) {
    case "no-telemetry":
      return (
        <EmptyState
          emblem
          title={`No ${noun} yet`}
          description="Send your first trace with the SDK and it shows up here within seconds."
          action={
            hasApiKey ? (
              <FirstTraceLink className={buttonVariants({ variant: "primary" })} />
            ) : (
              <ApiKeyCta
                projectId={projectId}
                hasApiKey={false}
                className={buttonVariants({ variant: "primary" })}
              />
            )
          }
          secondary={
            hasApiKey ? (
              <ApiKeyCta
                projectId={projectId}
                hasApiKey
                className={buttonVariants({ variant: "ghost" })}
              />
            ) : (
              docs
            )
          }
        />
      );
    case "events-only":
      return (
        <EmptyState
          emblem
          title={`No ${noun} yet`}
          description={`Your SDK is sending events, but no traces. Turn on tracing to see each ${runNoun.lower} step by step.`}
          action={
            <a
              href={TRACES_DOCS}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: "primary" })}
            >
              Set up tracing
            </a>
          }
        />
      );
    case "outside-window":
      return (
        <EmptyState
          icon={CalendarRange}
          title={`No ${noun} in this window`}
          description={
            latestAt
              ? `The latest one ${LATEST_VERB[unit]} ${formatTimestamp(latestAt)}.`
              : atHistoryStart
                ? undefined
                : "Try a wider window."
          }
          action={
            onWiden ? (
              <Button variant="secondary" onClick={onWiden.run}>
                {onWiden.label}
              </Button>
            ) : undefined
          }
        />
      );
    case "filtered":
      return (
        <EmptyState
          icon={SearchX}
          title={`No ${noun} match`}
          description="Nothing in this window matches these filters."
          action={
            onClearFilters ? (
              <Button variant="secondary" onClick={onClearFilters}>
                Clear filters
              </Button>
            ) : undefined
          }
        />
      );
  }
}
