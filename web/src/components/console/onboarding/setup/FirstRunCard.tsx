"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { SplitCardEvidence } from "@ratel/design-system/split-card";
import { toast } from "@ratel/design-system/toast";
import { Activity } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { addSetupDashboardAction } from "@/app/onboarding/actions";
import { useCardLook } from "@/components/console/agent/CardLook";
import { EvidenceBody } from "@/components/console/agent/evidence/bodies";
import { EvidenceFrame } from "@/components/console/agent/evidence/deck/frame";
import { useEvidenceRoom } from "@/components/console/agent/evidence/parts";
import { useOnboardingCard } from "@/lib/contracts/onboarding-card";
import { dashboardHref } from "@/lib/views/dashboards/links";
import type { CardEvidenceData } from "@/lib/views/home/card-evidence";
import { relativeTimeLabel } from "@/lib/views/intents/adaptive-view";
import { traceHref } from "@/lib/views/scorers/paths";
import { justArrived } from "./arrival";
import { FirstRunLegs } from "./FirstRunLegs";
import {
  SetupCardActions,
  SetupCardFrame,
  type SetupCardView,
  SkipButton,
  useSetupRefresh,
} from "./SetupCardFrame";

export type FirstRun = {
  run: Extract<CardEvidenceData, { kind: "run" }>;
  /** What the run cannot say, when it matters for this run; null for most runs. */
  note: string | null;
};

/** A run that is still open is read again this often, this many times. */
const OPEN_RUN_MS = 3_000;
const OPEN_RUN_READS = 40;
const MISSING_RUN_READS = 5;
/** The disc turns once the card is in place. */
const SUNRISE_MS = 450;

/**
 * The first run: how long it took, what came of it and its steps, all from the run itself. "Add
 * dashboard" makes the first template that the data fills. With no run to draw (SDK events only, or
 * a read that failed) the card is its words alone.
 */
export function FirstRunCard({
  projectId,
  card,
  first,
}: {
  projectId: string;
  card: SetupCardView;
  first: FirstRun | null;
}) {
  const room = useEvidenceRoom();
  const mood = useSunrise(projectId);
  const run = first?.run.run;
  const deck = useCardLook() === "deck";
  // With no run yet its spans may still be on their way; a project with SDK events only has none.
  useOpenRun(run ? run.incomplete : true, run ? OPEN_RUN_READS : MISSING_RUN_READS);
  return (
    <SetupCardFrame
      projectId={projectId}
      card={{ ...card, mood }}
      closable={Boolean(run)}
      actions={
        <SetupCardActions
          words={card.words}
          quiet={
            run ? (
              <Link
                href={traceHref(projectId, run.traceId)}
                className={cn(
                  buttonVariants({ size: "sm", variant: "ghost" }),
                  "rounded-full font-normal text-fg-muted",
                )}
              >
                View trace
              </Link>
            ) : (
              <SkipButton />
            )
          }
        >
          <AddDashboard projectId={projectId} card={card} />
        </SetupCardActions>
      }
      evidence={
        first && deck ? (
          <EvidenceFrame
            title="Your first run"
            fact={startedAgo(first.run.run.startedAt)}
            footer={first.note}
          >
            <FirstRunLegs data={first.run} />
          </EvidenceFrame>
        ) : first ? (
          <SplitCardEvidence
            icon={<Activity strokeWidth={1.5} />}
            title={first.run.run.title}
            fact={startedAgo(first.run.run.startedAt)}
            footer={
              first.note ? <p className="min-w-0 flex-1 text-pretty">{first.note}</p> : undefined
            }
          >
            <div className={room.body}>
              <EvidenceBody projectId={projectId} data={first.run} />
            </div>
          </SplitCardEvidence>
        ) : undefined
      }
    />
  );
}

const startedAgo = (at: string) => (
  <time dateTime={at} suppressHydrationWarning>
    {relativeTimeLabel(new Date(at), new Date())}
  </time>
);

function AddDashboard({ projectId, card }: { projectId: string; card: SetupCardView }) {
  const router = useRouter();
  const { refresh, busy } = useOnboardingCard();
  const [adding, setAdding] = useState(false);
  async function add() {
    setAdding(true);
    const made = await addSetupDashboardAction(projectId, {
      step: card.step,
      place: card.place,
      total: card.total,
    }).catch(() => ({ ok: false as const, error: "The network failed. Try again." }));
    setAdding(false);
    if (!made.ok) {
      toast({ title: "Couldn't add the dashboard", description: made.error, tone: "danger" });
      return;
    }
    toast({
      title: "Dashboard added",
      description: `${made.name}. It fills in as more runs arrive.`,
      tone: "success",
      action: {
        label: "Open",
        onClick: () => router.push(dashboardHref(projectId, made.dashboardId)),
      },
    });
    refresh();
  }
  return (
    <Button
      variant="primary"
      className="rounded-full"
      loading={adding || busy}
      onClick={() => void add()}
    >
      Add dashboard
    </Button>
  );
}

/** Night until the card is in place, when the run arrived while this tab listened; else sunrise. */
function useSunrise(projectId: string): SetupCardView["mood"] {
  const [night, setNight] = useState(() => justArrived.has(projectId));
  useEffect(() => {
    if (!night) return;
    const timer = window.setTimeout(() => {
      justArrived.clear(projectId);
      setNight(false);
    }, SUNRISE_MS);
    return () => window.clearTimeout(timer);
  }, [night, projectId]);
  return night ? "night" : "sunrise";
}

/** Reads the page again while the run is still open, `most` times: its root, and its time, come last. */
function useOpenRun(open: boolean, most: number) {
  const refresh = useSetupRefresh();
  const reads = useRef(0);
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      reads.current += 1;
      if (reads.current > most) window.clearInterval(timer);
      else refresh();
    }, OPEN_RUN_MS);
    return () => window.clearInterval(timer);
  }, [open, most, refresh]);
}
