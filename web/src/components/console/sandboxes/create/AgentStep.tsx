"use client";

import { Button } from "@ratel/design-system/button";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { toast } from "@ratel/design-system/toast";
import { Bot } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { redetectCodeAgentsAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import {
  type WizardChoices,
  wizardHref,
  type wizardTrail,
} from "@/lib/console/sandboxes/create-wizard";
import { ChoiceList } from "./ChoiceList";
import { WizardFrame } from "./WizardFrame";

/** How often the page asks again while the detection runs. */
const POLL_MS = 5000;
/** Past this, a detection that found nothing has finished with nothing. */
const DETECTION_MS = 10 * 60_000;

export type WizardAgent = { id: string; name: string; folder: string; language: string };

/**
 * Step 2: the code agents of the repository. While the detection runs (started at `since`), the
 * step waits with the elapsed time and asks again every 5 seconds.
 */
export function AgentStep({
  projectId,
  trail,
  choices,
  agents,
  canWrite,
}: {
  projectId: string;
  trail: ReturnType<typeof wizardTrail>;
  choices: WizardChoices;
  agents: readonly WizardAgent[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [choice, setChoice] = useState<string | null>(choices.agent ?? agents[0]?.id ?? null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, startTransition] = useTransition();
  const since = choices.since;
  const finding = agents.length === 0 && since !== null && now - since < DETECTION_MS;

  useEffect(() => {
    if (!finding) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => router.refresh(), POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [finding, router]);

  function findAgain() {
    const repo = choices.repo;
    if (repo === null) return;
    // Loading until the next page is on screen.
    startTransition(async () => {
      // An action that throws (the network, an outage) must not reach the error boundary: a
      // transition shows its error there.
      const result = await redetectCodeAgentsAction(projectId, repo).catch(() => ({
        ok: false as const,
        error: "Try again in a moment.",
      }));
      if (!result.ok) {
        toast({ title: "Couldn't find agents", description: result.error, tone: "danger" });
        return;
      }
      startTransition(() =>
        router.push(wizardHref(projectId, "agent", { repo, since: Date.now() })),
      );
    });
  }

  if (finding) {
    return (
      <WizardFrame
        trail={trail}
        title="Finding agents"
        line="You can leave this page and come back."
      >
        <p role="status" className="flex items-center gap-3 text-ui text-fg-muted">
          <DotLoader size="sm" />
          <span className="tabular-nums">{elapsed(now - (since ?? now))}</span>
        </p>
      </WizardFrame>
    );
  }
  if (agents.length === 0) {
    return (
      <WizardFrame
        trail={trail}
        title="No agents found"
        line="Ratel found no agent on the default branch yet."
        footer={
          <Button variant="primary" disabled={!canWrite} loading={busy} onClick={findAgain}>
            Find agents again
          </Button>
        }
      />
    );
  }
  return (
    <WizardFrame
      trail={trail}
      title="Choose an agent"
      line="Ratel builds a sandbox for this agent."
      footer={
        <Button
          variant="primary"
          disabled={choice === null}
          onClick={() =>
            choice &&
            router.push(wizardHref(projectId, "sandbox", { repo: choices.repo, agent: choice }))
          }
        >
          Continue
        </Button>
      }
    >
      <ChoiceList
        label="Agents"
        value={choice}
        onChange={setChoice}
        choices={agents.map((agent) => ({
          value: agent.id,
          icon: <Bot aria-hidden strokeWidth={1.5} />,
          title: agent.name,
          meta: `${agent.folder || "Repository root"} · ${agent.language}`,
        }))}
      />
    </WizardFrame>
  );
}

/** "1:05": minutes and seconds. */
function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
