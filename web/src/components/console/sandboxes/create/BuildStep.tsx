"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { toast } from "@ratel/design-system/toast";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { createSimulatedAgentAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import type { WizardChoices, wizardTrail } from "@/lib/console/sandboxes/create-wizard";
import { buildPageHref } from "@/lib/console/sandboxes/create-wizard";
import type { NotifyChoice } from "@/lib/views/repositories";
import { WizardFrame } from "./WizardFrame";

/**
 * Step 4. Simulated (with a builder only): `Build the sandbox` starts the build and opens its
 * page. Your image, and every path without a builder: the sandbox appears after the first push of
 * the workflow.
 */
export function BuildStep({
  projectId,
  trail,
  choices,
  agentName,
  sandboxesHref,
  defaultNotify,
  canWrite,
  builderAvailable,
}: {
  projectId: string;
  trail: ReturnType<typeof wizardTrail>;
  choices: WizardChoices;
  agentName: string;
  sandboxesHref: string;
  /** The Slack message the build starts with: a private DM when one is possible. */
  defaultNotify: NotifyChoice;
  canWrite: boolean;
  /** Whether the edition builds simulated sandboxes (`sandboxBuilderAvailable`). */
  builderAvailable: boolean;
}) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();

  function build() {
    const agent = choices.agent;
    if (!agent) return;
    // Loading until the next page is on screen.
    startTransition(async () => {
      // An action that throws (the network, an outage) must not reach the error boundary: a
      // transition shows its error there.
      const result = await createSimulatedAgentAction(projectId, agent, defaultNotify).catch(
        () => ({ ok: false as const, error: "Try again in a moment." }),
      );
      if (!result.ok) {
        toast({ title: "Couldn't start the build", description: result.error, tone: "danger" });
        return;
      }
      const { buildId } = result;
      startTransition(() => router.push(buildPageHref(projectId, buildId)));
    });
  }

  if (choices.path === "image" || !builderAvailable) {
    return (
      <WizardFrame
        trail={trail}
        title={`${agentName} runs your image`}
        line="Its sandbox appears in the list after the first push of the workflow."
        footer={
          <Link href={sandboxesHref} className={buttonVariants({ variant: "primary" })}>
            Go to Sandboxes
          </Link>
        }
      />
    );
  }
  return (
    <WizardFrame
      trail={trail}
      title={`Build the sandbox of ${agentName}`}
      line="Ratel builds a simulated environment from the code and the traces."
      footer={
        <Button variant="primary" disabled={!canWrite} loading={busy} onClick={build}>
          Build the sandbox
        </Button>
      }
    />
  );
}
