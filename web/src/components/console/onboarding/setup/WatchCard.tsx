"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { SplitCardEvidence } from "@ratel/design-system/split-card";
import { toast } from "@ratel/design-system/toast";
import { BellRing, CircleAlert, CircleCheck, ShieldCheck } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { startWatchingAction } from "@/app/onboarding/actions";
import { SlackLogo } from "@/components/console/onboarding/flow/steps/brand-logos";
import { CardChannelRow } from "@/components/console/onboarding/flow/steps/card-channel-row";
import type { WatchChoice } from "@/lib/console/onboarding/plan/watch";
import { useOnboardingCard } from "@/lib/contracts/onboarding-card";
import { INSTALL_NOTICES } from "@/lib/views/slack/types";
import { SETUP_BODY, SetupRow, SetupRows, SetupSkeleton, Switch } from "./parts";
import { SetupCardActions, SetupCardFrame, type SetupCardView } from "./SetupCardFrame";

/** Where the alerts go, and what the person can do about it. */
export type WatchTarget =
  /** To these destinations, or to the channel of the agent's cards. */
  | { kind: "slack"; label: string }
  /** Slack is connected, and an admin can pick the channel here. */
  | { kind: "pick" }
  /** Slack is not connected, and this person can connect it. */
  | { kind: "connect"; href: string }
  /** The console alone. */
  | { kind: "console" };

export type WatchSetup = { signals: readonly WatchChoice[]; target: WatchTarget };

/**
 * What should I watch for you: two alerts and one scorer as switches. "Start watching" makes the
 * chosen ones in one action; one that fails is named on its row, and the others stay.
 */
export function WatchCard({
  projectId,
  card,
  setup,
}: {
  projectId: string;
  card: SetupCardView;
  /** Null while it loads. */
  setup: WatchSetup | null;
}) {
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [made, setMade] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState<Readonly<Record<string, string>>>({});
  const signals = setup?.signals ?? [];
  const chosen = signals.filter(({ id }) => !off.has(id) && !made.has(id));
  return (
    <SetupCardFrame
      projectId={projectId}
      card={card}
      held={Object.keys(failed).length > 0}
      actions={
        <SetupCardActions words={card.words}>
          <Start
            projectId={projectId}
            card={card}
            chosen={chosen.map(({ id }) => id)}
            some={made.size > 0}
            onResult={(done, problems) => {
              setMade(new Set([...made, ...done]));
              setFailed(problems);
            }}
          />
        </SetupCardActions>
      }
      evidence={
        <SplitCardEvidence
          icon={<BellRing strokeWidth={1.5} />}
          title="Monitoring"
          fact="Suggested"
          footer={<Target projectId={projectId} target={setup?.target ?? { kind: "console" }} />}
        >
          {setup ? (
            <div className={cn("flex flex-col justify-center", SETUP_BODY)}>
              <SetupRows label="Signals to watch">
                {signals.map(({ id, kind, name, detail }) => (
                  <SetupRow
                    key={id}
                    icon={
                      kind === "alert" ? (
                        <BellRing strokeWidth={1.5} />
                      ) : (
                        <ShieldCheck strokeWidth={1.5} />
                      )
                    }
                    name={name}
                    detail={
                      failed[id] ? (
                        <span role="alert" className="text-danger">
                          {`Not made: ${failed[id]}`}
                        </span>
                      ) : (
                        detail
                      )
                    }
                  >
                    <Badge>{kind === "alert" ? "Alert" : "Scorer"}</Badge>
                    {made.has(id) ? (
                      <CircleCheck aria-label="Made" className="size-5 shrink-0 text-success" />
                    ) : (
                      <Switch
                        label={name}
                        checked={!off.has(id)}
                        onChange={(on) => {
                          const next = new Set(off);
                          if (on) next.delete(id);
                          else next.add(id);
                          setOff(next);
                        }}
                      />
                    )}
                  </SetupRow>
                ))}
              </SetupRows>
            </div>
          ) : (
            <SetupSkeleton />
          )}
        </SplitCardEvidence>
      }
    />
  );
}

function Start({
  projectId,
  card,
  chosen,
  some,
  onResult,
}: {
  projectId: string;
  card: SetupCardView;
  chosen: readonly string[];
  /** Some signals are made already: the rest failed, and the person can go on without them. */
  some: boolean;
  onResult: (made: readonly string[], failed: Readonly<Record<string, string>>) => void;
}) {
  const { refresh, busy } = useOnboardingCard();
  const [starting, setStarting] = useState(false);
  const done = () => {
    toast({
      title: "I'm watching",
      description: "I bring you a card when something needs you.",
      tone: "success",
    });
    refresh();
  };
  async function start() {
    if (chosen.length === 0) return done();
    setStarting(true);
    const result = await startWatchingAction(projectId, chosen, {
      step: card.step,
      place: card.place,
      total: card.total,
    }).catch(() => ({ ok: false as const, error: "The network failed. Try again." }));
    setStarting(false);
    if (!result.ok) {
      toast({ title: "Couldn't start", description: result.error, tone: "danger" });
      return;
    }
    if (result.problem) {
      toast({
        title: "Slack did not take the alerts",
        description: `${result.problem} They show in the console.`,
        tone: "danger",
      });
    }
    onResult(result.made, Object.fromEntries(result.failed.map(({ id, error }) => [id, error])));
    if (result.failed.length === 0) done();
  }
  return (
    <Button
      variant="primary"
      className="rounded-full"
      loading={starting || busy}
      // With nothing chosen there is nothing to start, but for a person who goes on after a failure.
      disabled={chosen.length === 0 && !some}
      onClick={() => void start()}
    >
      {chosen.length === 0 && some ? "Continue" : some ? "Try again" : "Start watching"}
    </Button>
  );
}

/** Where the alerts go. Slack is connected from here, and comes back to this card. */
function Target({ projectId, target }: { projectId: string; target: WatchTarget }) {
  const notice = useSearchParams().get("slack");
  const problem =
    notice && notice !== "connected" && Object.hasOwn(INSTALL_NOTICES, notice)
      ? INSTALL_NOTICES[notice as keyof typeof INSTALL_NOTICES]
      : null;
  if (target.kind === "pick") {
    return (
      <div className="min-w-0 flex-1">
        <CardChannelRow projectId={projectId} channel={null} canPick />
      </div>
    );
  }
  return (
    <>
      {problem ? (
        <p role="alert" className="flex min-w-0 flex-1 items-center gap-2 text-danger">
          <CircleAlert aria-hidden className="size-4 shrink-0" />
          {problem}
        </p>
      ) : (
        <p className="min-w-0 flex-1 truncate">
          {target.kind === "slack"
            ? `Alerts go to ${target.label} and show here.`
            : "Alerts show here, in the console."}
        </p>
      )}
      {target.kind === "connect" ? (
        // A route handler that leaves the site: not a client navigation.
        <a
          href={target.href}
          className={cn(buttonVariants({ size: "sm" }), "shrink-0 rounded-full")}
        >
          <SlackLogo className="size-3.5" />
          Connect Slack
        </a>
      ) : null}
    </>
  );
}
