"use client";

import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import type { ReactNode } from "react";
import { useRefreshWhile } from "@/components/console/evals/use-refresh-while";
import type { RunPageModel } from "@/lib/views/harness/page-model";
import { GainSummary } from "./GainSummary";
import { RunDetails } from "./RunDetails";
import { WhatToShip } from "./WhatToShip";

/**
 * One run, from the top: what it gained, what to ship, and closed, how the test ran. The page of a
 * run and the prompt and playbook parts of the agent show the same view.
 */
export function HarnessRunView({
  model,
  projectId,
  canShip,
  configUrl,
  newRun,
}: {
  model: RunPageModel;
  projectId: string;
  /** False in a support session, which changes nothing. */
  canShip: boolean;
  /** The address of `GET /v1/agent-config` on this deployment. */
  configUrl: string;
  /** The button that starts a run of the same part. */
  newRun?: ReactNode;
}) {
  useRefreshWhile(model.state.open);
  return (
    <>
      {model.outcome ? (
        <Callout tone={model.outcome.tone} title={model.outcome.title}>
          {model.outcome.text}
        </Callout>
      ) : null}
      {model.state.open ? <Progress model={model} /> : null}
      <GainSummary model={model} />
      <WhatToShip model={model} projectId={projectId} canShip={canShip} newRun={newRun} />
      <RunDetails model={model} configUrl={configUrl} />
    </>
  );
}

function Progress({ model: { progress, state } }: { model: RunPageModel }) {
  if (!progress) return <p className="text-ui text-fg-muted">{state.label}</p>;
  const { method, phase, steps, message } = progress;
  return (
    <Section title="Progress">
      <div className="text-ui">
        <span className="font-medium text-fg">{method}</span>{" "}
        <span className="text-fg-muted">
          {phase}, {steps === 1 ? "1 step" : `${steps} steps`}
        </span>
        {message ? <p className="text-xs text-fg-subtle">{message}</p> : null}
      </div>
    </Section>
  );
}
