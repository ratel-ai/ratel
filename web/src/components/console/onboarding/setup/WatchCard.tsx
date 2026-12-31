"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { SplitCardEvidence } from "@ratel/design-system/split-card";
import { toast } from "@ratel/design-system/toast";
import {
  Activity,
  BellRing,
  Check,
  CircleAlert,
  CircleCheck,
  House,
  ShieldCheck,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { startWatchingAction } from "@/app/onboarding/actions";
import { SlackLogo } from "@/components/console/onboarding/setup/brand-logos";
import { CardChannelRow } from "@/components/console/onboarding/setup/CardChannelRow";
import type { WatchSignal } from "@/lib/console/onboarding/plan/watch";
import { requestTour } from "@/lib/console/onboarding/tour-request";
import { useOnboardingCard } from "@/lib/contracts/onboarding-card";
import type { OnboardingCardWords } from "@/lib/contracts/onboarding-plan";
import { INSTALL_NOTICES } from "@/lib/views/slack/types";
import { useKept, useSetupHold } from "./hold";
import { SetupRow, SetupRows, SetupSkeleton, Switch, useSetupBody } from "./parts";
import {
  QuietButton,
  SetupCardActions,
  SetupCardFrame,
  type SetupCardView,
} from "./SetupCardFrame";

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

export type WatchSetup = { signals: readonly WatchSignal[]; target: WatchTarget };

const NO_SIGNALS: ReadonlySet<string> = new Set();
const NO_FAILURES: Readonly<Record<string, string>> = {};

/**
 * What should I watch for you: two alerts and one scorer as switches. "Start watching" makes the
 * chosen ones in one action; one that fails is named on its row, and the others stay. When it was
 * the last step, the card says in its place that the setup is complete, until the person goes on.
 */
export function WatchCard({
  projectId,
  card,
  projectName,
  last,
  setup,
}: {
  projectId: string;
  card: SetupCardView;
  projectName: string;
  /** No other step is to do: once it watches, the setup is complete. */
  last: boolean;
  /** Null while it loads. */
  setup: WatchSetup | null;
}) {
  const room = useSetupBody();
  const { hold, setHold } = useSetupHold();
  const complete = hold === "complete";
  const [off, setOff] = useKept<ReadonlySet<string>>("watch.off", NO_SIGNALS);
  const [made, setMade] = useKept<ReadonlySet<string>>("watch.made", NO_SIGNALS);
  const [failed, setFailed] = useKept<Readonly<Record<string, string>>>(
    "watch.failed",
    NO_FAILURES,
  );
  const signals = setup?.signals ?? [];
  const chosen = signals.filter(({ id }) => !off.has(id) && !made.has(id));
  return (
    <SetupCardFrame
      projectId={projectId}
      card={complete ? { ...card, words: completeWords(projectName) } : card}
      actions={
        complete ? (
          <Complete />
        ) : (
          <SetupCardActions words={card.words}>
            <Start
              projectId={projectId}
              card={card}
              chosen={chosen}
              some={made.size > 0}
              last={last}
              onResult={(done, problems) => {
                setMade(new Set([...made, ...done]));
                setFailed(problems);
              }}
              onComplete={() => {
                setHold("complete");
              }}
            />
          </SetupCardActions>
        )
      }
      evidence={
        <SplitCardEvidence
          icon={<BellRing strokeWidth={1.5} />}
          title="Monitoring"
          fact={
            complete ? (
              <span className="flex items-center gap-1.5 text-success">
                <CircleCheck aria-hidden className="size-3.5" />
                Live
              </span>
            ) : (
              "Suggested"
            )
          }
          footer={
            <Target
              projectId={projectId}
              target={setup?.target ?? { kind: "console" }}
              made={made.size > 0}
            />
          }
        >
          {setup ? (
            <div className={cn("flex flex-col", room.centered)}>
              <SetupRows label="Signals to watch">
                {(complete ? signals.filter(({ id }) => made.has(id)) : signals).map(
                  ({ id, kind, name, detail }) => (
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
                        <span className="flex shrink-0 items-center gap-1.5 text-ui text-success">
                          <Activity aria-hidden className="size-3.5" />
                          Watching
                        </span>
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
                  ),
                )}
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
  last,
  onResult,
  onComplete,
}: {
  projectId: string;
  card: SetupCardView;
  chosen: readonly WatchSignal[];
  /** Some signals are made already: the rest failed, and the person can go on without them. */
  some: boolean;
  last: boolean;
  onResult: (made: readonly string[], failed: Readonly<Record<string, string>>) => void;
  /** The setup ends here. */
  onComplete: () => void;
}) {
  const { hold, setHold } = useSetupHold();
  const { refresh, busy } = useOnboardingCard();
  const done = () => {
    if (last) return onComplete();
    setHold(null);
    toast({
      title: "I'm watching",
      description: "I bring you a card when something needs you.",
      tone: "success",
    });
    refresh();
  };
  async function start() {
    if (chosen.length === 0) return done();
    // What the action makes is a new state of the setup: the card stays to say what came of it.
    setHold("busy");
    const result = await startWatchingAction(projectId, chosen, {
      step: card.step,
      place: card.place,
      total: card.total,
    }).catch(() => ({ ok: false as const, error: "The network failed. Try again." }));
    if (!result.ok) {
      setHold(some ? "failed" : null);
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
    else setHold("failed");
  }
  return (
    <Button
      variant="primary"
      className="rounded-full"
      loading={hold === "busy" || busy}
      // With nothing chosen there is nothing to start, but for a person who goes on after a failure.
      disabled={chosen.length === 0 && !some}
      onClick={() => void start()}
    >
      {chosen.length === 0 && some ? "Continue" : some ? "Try again" : "Start watching"}
    </Button>
  );
}

/** The words of the card once the setup is complete. */
const completeWords = (projectName: string): OnboardingCardWords => ({
  topic: ["Setup", "Complete"],
  title: `I’m watching ${projectName}`,
  text: "Setup is complete. I bring you a card when something needs you.",
  pose: "waving",
});

/** "Got it" goes on to the agent's cards; the tour is an offer, and never opens by itself here. */
function Complete() {
  const { refresh, busy } = useOnboardingCard();
  const { setHold } = useSetupHold();
  const leave = () => {
    setHold(null);
    refresh();
  };
  return (
    <div className="flex w-full items-center justify-between gap-2 py-2">
      <span className="-ml-2.5">
        <QuietButton
          disabled={busy}
          onClick={() => {
            leave();
            requestTour();
          }}
        >
          Take the tour
        </QuietButton>
      </span>
      {/* The button that was pressed is gone: the focus goes to the one in its place. */}
      <Button variant="primary" className="rounded-full" loading={busy} autoFocus onClick={leave}>
        Got it
      </Button>
    </div>
  );
}

/** Where the alerts go: the console always, and Slack, which connects here and comes back here. */
function Target({
  projectId,
  target,
  made,
}: {
  projectId: string;
  target: WatchTarget;
  /** The alerts are there: the row says where they go, and offers no place that they do not go to. */
  made: boolean;
}) {
  const notice = useSearchParams().get("slack");
  const problem =
    notice && notice !== "connected" && Object.hasOwn(INSTALL_NOTICES, notice)
      ? INSTALL_NOTICES[notice as keyof typeof INSTALL_NOTICES]
      : null;
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2 py-2">
      <span>Send alerts to</span>
      <Place icon={<House strokeWidth={1.5} />}>Console</Place>
      {target.kind === "slack" ? (
        <Place icon={<SlackLogo />}>{target.label}</Place>
      ) : made ? null : target.kind === "connect" ? (
        // A route handler that leaves the site: not a client navigation.
        <a
          href={target.href}
          className={cn(buttonVariants({ size: "sm" }), "shrink-0 rounded-full")}
        >
          <SlackLogo className="size-3.5" />
          Connect Slack
        </a>
      ) : target.kind === "pick" ? (
        <div className="min-w-56 flex-1">
          <CardChannelRow projectId={projectId} channel={null} canPick />
        </div>
      ) : null}
      {problem ? (
        <p role="alert" className="flex basis-full items-center gap-2 text-danger">
          <CircleAlert aria-hidden className="size-4 shrink-0" />
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/** A place that gets the alerts. */
function Place({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="flex h-7 min-w-0 items-center gap-1.5 rounded-full border border-line px-2.5 text-fg [&_svg]:size-3.5 [&_svg]:shrink-0">
      {icon}
      <span className="truncate">{children}</span>
      <Check aria-label="On" className="text-success" />
    </span>
  );
}
