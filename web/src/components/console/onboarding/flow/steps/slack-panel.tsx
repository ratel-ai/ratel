"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { Callout } from "@ratel/design-system/states";
import { CircleCheck } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { type ReactNode, Suspense } from "react";
import type { SlackPanel } from "@/lib/console/onboarding/flow/panels";
import { CANNOT_STORE, INSTALL_NOTICES, SLACK_UNAVAILABLE } from "@/lib/views/slack/types";

export function SlackPanelView({
  organizationName,
  view,
  installHref,
  settingsHref,
  cards,
}: {
  organizationName: string;
  view: SlackPanel;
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
      <Body
        organizationName={organizationName}
        view={view}
        installHref={installHref}
        settingsHref={settingsHref}
        cards={cards}
      />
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
          text={
            view.again
              ? "Slack stopped accepting the app's token. Connect it again so alerts and the agent reach your channels."
              : `Install the Slack app for ${organizationName}, so alerts and the project agent can post to your channels.`
          }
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

function Lead({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-4">
      <p className="text-ui text-fg-muted">{text}</p>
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
