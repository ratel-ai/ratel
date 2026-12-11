"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { Callout } from "@ratel/design-system/states";
import { CircleCheck, Hash, MessageSquareText } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { type ReactNode, Suspense } from "react";
import type { SlackPanel } from "@/lib/console/onboarding/flow/panels";
import { CANNOT_STORE, INSTALL_NOTICES, SLACK_UNAVAILABLE } from "@/lib/views/slack/types";
import type { PanelStyle } from "./github-panel";
import { AccountRow, PanelCard, PermissionList, PreviewHeader } from "./panel-parts";

export function SlackPanelView({
  organizationName,
  view,
  installHref,
  settingsHref,
  cards,
  style,
  projectName,
  channelPicker,
}: {
  organizationName: string;
  view: SlackPanel;
  style?: PanelStyle;
  projectName: string;
  /** Prototype: the compact channel row of the inline direction. */
  channelPicker?: ReactNode;
  /** Add to Slack, back to this step. */
  installHref: string;
  /** The organization's Settings › Slack, where an admin configures the app. */
  settingsHref: string;
  /** The project agent's card channel, when the project has its agent. */
  cards: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4">
      <Suspense fallback={null}>
        <InstallNotice />
      </Suspense>
      {style && (view.kind === "install" || view.kind === "connected") ? (
        <StyledBody
          style={style}
          view={view}
          installHref={installHref}
          projectName={projectName}
          channelPicker={channelPicker}
        />
      ) : (
        <Body
          organizationName={organizationName}
          view={view}
          installHref={installHref}
          settingsHref={settingsHref}
          cards={cards}
        />
      )}
    </div>
  );
}

function StyledBody({
  style,
  view,
  installHref,
  projectName,
  channelPicker,
}: {
  style: PanelStyle;
  view: Extract<SlackPanel, { kind: "install" | "connected" }>;
  installHref: string;
  projectName: string;
  channelPicker: ReactNode;
}) {
  if (view.kind === "install") {
    return (
      <div className="flex flex-col items-start gap-4">
        {view.again ? (
          <p className="text-ui text-fg-muted">
            Slack stopped accepting the app's token. Connect it again.
          </p>
        ) : style === "preview" ? (
          <PanelCard>
            <PreviewHeader label="In your channel" detail="#agent-alerts" />
            <SlackMessage projectName={projectName} />
          </PanelCard>
        ) : (
          <PermissionList
            label="The Slack app"
            items={[
              { icon: MessageSquareText, text: "Posts only in the channels you choose." },
              { icon: Hash, text: "Lists your channels so you can pick one." },
            ]}
          />
        )}
        {/* A route handler that leaves the site: not a client navigation. */}
        <a href={installHref} className={buttonVariants({ variant: "primary" })}>
          {view.again ? "Connect again" : "Add to Slack"}
        </a>
      </div>
    );
  }
  if (style === "preview") {
    return (
      <div className="flex flex-col gap-4">
        <PanelCard>
          <PreviewHeader label="Connected" detail={<span translate="no">{view.teamName}</span>} />
          <SlackMessage projectName={projectName} />
          {channelPicker}
        </PanelCard>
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

/** An alert as it reads in a Slack channel, about this project. */
function SlackMessage({ projectName }: { projectName: string }) {
  return (
    <div className="flex gap-3 px-4 py-3.5">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-accent-mark text-on-accent-mark">
        <BadgerMark aria-hidden className="size-5" />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex items-baseline gap-1.5 text-ui">
          <span className="font-semibold text-fg">Ratel</span>
          <span className="rounded-sm bg-hover px-1 text-xs leading-4 font-medium text-fg-subtle">
            APP
          </span>
          <span className="text-xs text-fg-faint tabular-nums">9:41</span>
        </p>
        <div className="border-l-[3px] border-danger pl-3">
          <p className="text-ui font-medium text-fg">
            Error rate above 5% on <span className="break-words">{projectName}</span>
          </p>
          <p className="text-xs text-fg-subtle">12 of 180 runs failed in the last hour.</p>
        </div>
      </div>
    </div>
  );
}

function Body({
  organizationName,
  view,
  installHref,
  settingsHref,
  cards,
}: {
  organizationName: string;
  view: SlackPanel;
  installHref: string;
  settingsHref: string;
  cards: ReactNode;
}) {
  switch (view.kind) {
    case "connected":
      return (
        <div className="flex flex-col gap-4">
          <p role="status" className="flex items-center gap-2 text-ui text-fg">
            <CircleCheck aria-hidden className="size-4 shrink-0 text-success" strokeWidth={1.5} />
            <span className="min-w-0">
              Slack is connected to <span className="font-medium">{view.teamName}</span>, for every
              project of {organizationName}.
            </span>
          </p>
          {cards}
        </div>
      );
    case "install":
      return (
        <Lead
          text={view.again ? "Slack stopped accepting the app's token. Connect it again." : null}
        >
          {/* A route handler that leaves the site: not a client navigation. */}
          <a href={installHref} className={buttonVariants({ variant: "primary" })}>
            {view.again ? "Connect again" : "Add to Slack"}
          </a>
        </Lead>
      );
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
