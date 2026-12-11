"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { Callout } from "@ratel/design-system/states";
import { CircleCheck } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import type { SlackPanel } from "@/lib/console/onboarding/flow/panels";
import { CANNOT_STORE, INSTALL_NOTICES, SLACK_UNAVAILABLE } from "@/lib/views/slack/types";
import { StepCta } from "../step-cta";
import { AccountRow, PanelCard } from "./panel-parts";
import { SuccessThenNext } from "./success-then-next";

export function SlackPanelView({
  organizationName,
  view,
  installHref,
  settingsHref,
  nextHref,
  channelPicker,
}: {
  organizationName: string;
  view: SlackPanel;
  /** The flow's next step: back from Add to Slack with nothing to choose, the flow goes on. */
  nextHref: string;
  /** Once connected, the channel of the project agent's cards, in one row. */
  channelPicker?: ReactNode;
  /** Add to Slack, back to this step. */
  installHref: string;
  /** The organization's Settings › Slack, where an admin configures the app. */
  settingsHref: string;
}) {
  // Back from Add to Slack with nothing to choose: the step says it worked, then goes on.
  const [connected, setConnected] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <Suspense fallback={null}>
        <InstallNotice />
        <AdvanceAfterInstall
          ready={view.kind === "connected" && (!view.cards?.canPick || view.cards.channel !== null)}
          onReady={() => setConnected(true)}
        />
      </Suspense>
      {connected && view.kind === "connected" ? (
        <SuccessThenNext message={`Slack is connected to ${view.teamName}.`} nextHref={nextHref} />
      ) : view.kind === "install" || view.kind === "connected" ? (
        <StepBody view={view} installHref={installHref} channelPicker={channelPicker} />
      ) : (
        <Body organizationName={organizationName} view={view} settingsHref={settingsHref} />
      )}
    </div>
  );
}

/** Before Slack connects, the button; after, the workspace and the channel of the agent's cards. */
function StepBody({
  view,
  installHref,
  channelPicker,
}: {
  view: Extract<SlackPanel, { kind: "install" | "connected" }>;
  installHref: string;
  channelPicker: ReactNode;
}) {
  if (view.kind === "install") {
    return (
      <div className="flex flex-col items-start gap-4">
        {view.again ? (
          <p className="text-ui text-fg-muted">
            Slack stopped accepting the app's token. Connect it again.
          </p>
        ) : null}
        {/* A route handler that leaves the site: not a client navigation. */}
        <StepCta>
          <a href={installHref} className={buttonVariants({ variant: "primary" })}>
            {view.again ? "Connect again" : "Add to Slack"}
          </a>
        </StepCta>
      </div>
    );
  }
  return (
    <PanelCard>
      <AccountRow
        name={view.teamName}
        action={
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-success">
            <CircleCheck aria-hidden className="size-3.5" strokeWidth={1.75} />
            Connected
          </span>
        }
      />
      {channelPicker}
    </PanelCard>
  );
}

/**
 * Back from Add to Slack (`?slack=connected`) with no channel to choose: a Continue would ask for
 * nothing, so the step says Slack is connected and the flow goes on by itself.
 */
function AdvanceAfterInstall({ ready, onReady }: { ready: boolean; onReady: () => void }) {
  const justInstalled = useSearchParams().get("slack") === "connected";
  const done = useRef(false);
  useEffect(() => {
    if (!ready || !justInstalled || done.current) return;
    done.current = true;
    onReady();
  }, [ready, justInstalled, onReady]);
  return null;
}

/** The states where something stands in the way of connecting Slack. */
function Body({
  organizationName,
  view,
  settingsHref,
}: {
  organizationName: string;
  view: Exclude<SlackPanel, { kind: "install" | "connected" }>;
  settingsHref: string;
}) {
  switch (view.kind) {
    case "configure":
      return (
        <Lead text="This organization has no Slack app yet. Configure it once in the organization's Settings › Slack, then install it.">
          <Link href={settingsHref} className={buttonVariants({ variant: "primary" })}>
            Configure your Slack app
          </Link>
        </Lead>
      );
    case "ask_admin":
      return (
        <Note>
          {view.what === "install"
            ? `Only an admin of ${organizationName} installs the Slack app. Ask one of them to open this step, or skip it for now.`
            : `${organizationName} has no Slack app yet, and only an admin configures it. Ask one of them, or skip this step for now.`}
        </Note>
      );
    case "unavailable":
      return <Note>{SLACK_UNAVAILABLE}</Note>;
    case "cannot_store":
      return <Note>{CANNOT_STORE}</Note>;
  }
}

function Note({ children }: { children: ReactNode }) {
  return <p className="text-ui text-fg-muted">{children}</p>;
}

function Lead({ text, children }: { text: string | null; children: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-4">
      {text ? <p className="text-ui text-fg-muted">{text}</p> : null}
      {children}
    </div>
  );
}

/** How the install ended, from the address the Slack callback sent the person back to. */
function InstallNotice() {
  const notice = useSearchParams().get("slack");
  if (!notice || !Object.hasOwn(INSTALL_NOTICES, notice) || notice === "connected") return null;
  return <Callout tone="danger">{INSTALL_NOTICES[notice as keyof typeof INSTALL_NOTICES]}</Callout>;
}
