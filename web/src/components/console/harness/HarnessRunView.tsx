"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import type { ReactNode } from "react";
import { useRefreshWhile } from "@/components/console/evals/use-refresh-while";
import type { RunNow, RunPageModel } from "@/lib/views/harness/page-model";
import { HowTrained } from "./HowTrained";
import { LiveResult } from "./LiveResult";
import { Proof } from "./Proof";
import { ResultCard } from "./ResultCard";
import { TrainedText } from "./TrainedText";
import { WhatChanged } from "./WhatChanged";

/**
 * One run, in the order of the questions of a reader: what it trained and what that gained, what
 * changed, the proof, the full text, and closed, how it was trained.
 */
export function HarnessRunView({
  model,
  projectId,
  canShip,
  configUrl,
  newRun,
  quality,
  shares,
}: {
  model: RunPageModel;
  projectId: string;
  /** False in a support session, which changes nothing. */
  canShip: boolean;
  /** The address of `GET /v1/agent-config` on this deployment. */
  configUrl: string;
  /** The button that starts a run of the same part. */
  newRun?: ReactNode;
  /** Live quality and what Ratel did: below the result, which a person can act on. */
  quality?: ReactNode;
  /** What each part adds to the overall score. */
  shares?: ReactNode;
}) {
  useRefreshWhile(model.state.open);
  const { outcome, now, live, proof, prompt, playbook } = model;
  const trained = prompt ?? playbook;
  const failed = model.arms?.filter(({ state }) => state === "failed") ?? [];
  return (
    <>
      {outcome ? (
        <Callout
          tone={outcome.tone}
          title={outcome.title}
          // A run with a text has its next step at the text.
          action={trained && !model.nextTest?.ready ? undefined : newRun}
        >
          <p>{outcome.text}</p>
          {model.nextTest ? (
            <p className="mt-2" data-next-test={model.nextTest.ready ? "ready" : "missing"}>
              {model.nextTest.text}
            </p>
          ) : null}
        </Callout>
      ) : null}
      {now ? <Now now={now} message={model.progress?.message ?? null} /> : null}
      {/* While the test goes on, the text is there to read, but it is no result. */}
      {model.state.open ? null : (
        <ResultCard model={model} projectId={projectId} canShip={canShip} newRun={newRun} />
      )}
      {failed.map(({ arm, title, message }) => (
        <Callout key={arm} tone="danger" title={`${title}: could not be scored`}>
          {message}
        </Callout>
      ))}
      {quality}
      {live ? (
        <Section
          title="On live traffic"
          description="Your own scorers, on the runs from the 7 days before and the 7 days after it went live."
        >
          <LiveResult live={live} />
        </Section>
      ) : null}
      {trained ? <WhatChanged changes={trained.changes} /> : null}
      {proof ? <Proof proof={proof} /> : null}
      <TrainedText prompt={prompt} playbook={playbook} />
      <HowTrained model={model} configUrl={configUrl} shares={shares} />
    </>
  );
}

function Now({ now: { title, text, share }, message }: { now: RunNow; message: string | null }) {
  return (
    <section
      aria-label="Progress"
      className="flex flex-col gap-2 rounded-lg border border-line bg-raised p-5 shadow-card"
      data-now=""
    >
      <h2 className="text-lg font-semibold text-fg">{title}</h2>
      <p className="max-w-3xl text-ui text-fg-muted">{text}</p>
      {share === null ? null : (
        <div
          role="progressbar"
          aria-label="Answers done"
          aria-valuenow={Math.round(share * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-2 max-w-3xl overflow-hidden rounded-full bg-mark-track"
        >
          <span
            className="block h-full rounded-full bg-fg-muted"
            style={{ width: `${share * 100}%` }}
          />
        </div>
      )}
      {message ? (
        <p className="text-xs">
          <StatusDot tone="warning" label={message} />
        </p>
      ) : null}
    </section>
  );
}
