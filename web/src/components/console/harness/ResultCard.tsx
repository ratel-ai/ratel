import { StatusDot } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import Link from "next/link";
import type { ReactNode } from "react";
import { formatPercent } from "@/lib/synthesis/traces/v2/format";
import type { ArmView, GainView, RunPageModel } from "@/lib/views/harness/page-model";
import { CopyText } from "./CopyText";
import { ShipCandidate } from "./ShipCandidate";

/** The headings that the links of the result lead to. */
export const PROOF_ID = "harness-proof";
export const TEXT_ID = "harness-text";

const LINK =
  "rounded-md font-medium text-fg underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-focus";

/** What the run trained, what it gained, how sure that is, and the text to copy. */
export function ResultCard({
  model,
  projectId,
  canShip,
  newRun,
}: {
  model: RunPageModel;
  projectId: string;
  canShip: boolean;
  newRun: ReactNode;
}) {
  const { gain, prompt, playbook, proof, live, nextTest } = model;
  const learned = prompt ?? playbook;
  if (!gain && !learned) return null;
  const isProven = gain?.kind === "better";
  const worse = proof?.counts.worse ?? 0;
  return (
    <section
      aria-labelledby="harness-result"
      data-result={gain?.kind ?? "none"}
      className="flex flex-col gap-5 rounded-lg border border-line bg-raised p-5 shadow-card"
    >
      <h2 id="harness-result" className="max-w-3xl text-lg font-semibold text-balance text-fg">
        {gain?.title ?? (prompt ? "The new system prompt" : "The new playbook")}
      </h2>
      {nextTest ? (
        <p className="text-ui">
          <StatusDot tone="warning" label="Not tested" />
        </p>
      ) : null}
      {gain ? <Gain gain={gain} /> : null}
      {learned ? (
        <div className="flex flex-col gap-3 border-t border-line pt-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <CopyText
              text={prompt ? prompt.text : (playbook?.markdown ?? "")}
              label={prompt ? "Copy prompt" : "Copy playbook"}
              variant={isProven && live?.verdict !== "worse" ? "primary" : "secondary"}
            />
            <ShipCandidate
              projectId={projectId}
              ship={learned.ship}
              allowed={canShip}
              proven={isProven}
              newRun={newRun}
              before={prompt ? prompt.old : (playbook?.old?.markdown ?? "")}
              isWorse={live?.verdict === "worse"}
            />
            {prompt && !prompt.inCatalog ? (
              <Link
                href={`/project/${projectId}/catalogs/prompts?new=1`}
                className="rounded-md text-ui text-fg-muted outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus"
              >
                Add a prompt to the Catalog
              </Link>
            ) : null}
          </div>
          {gain && !isProven ? (
            <p className="max-w-3xl text-ui text-fg-muted" data-not-advised="">
              Ratel does not advise you to use this text. You can still copy it.
            </p>
          ) : null}
          {live ? null : (
            <p className="max-w-3xl text-xs text-fg-muted" data-must-read="">
              Read{" "}
              <a href={`#${TEXT_ID}`} className={LINK}>
                the full text
              </a>{" "}
              before you use it
              {worse > 0 ? (
                <>
                  , and{" "}
                  <a href={`#${PROOF_ID}`} className={LINK}>
                    {worse === 1 ? "the case" : `the ${worse} cases`} that got worse
                  </a>
                </>
              ) : null}
              .{" "}
              {gain
                ? "The score shows only what your eval checks: a prompt once learned to hide the agent's earlier mistakes from the customer, and the score did not show it."
                : null}
            </p>
          )}
        </div>
      ) : null}
    </section>
  );
}

/** Only a gain that the test proves is green: another one must not look like a success. */
const DIFFERENCE: Record<GainView["kind"], string> = {
  better: "text-success",
  worse: "text-danger",
  close: "text-fg",
  unreliable: "text-fg",
};
const BAR: Record<GainView["kind"], string> = {
  better: "bg-success",
  worse: "bg-danger",
  close: "bg-fg-muted",
  unreliable: "bg-fg-faint",
};

function Gain({ gain }: { gain: GainView }) {
  const { kind, headline, text, cost, before, after, against, labels } = gain;
  return (
    <div className="grid gap-x-10 gap-y-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <div className="grid grid-cols-2 gap-x-6">
        <Rate label={labels.before} arm={before} color="bg-fg-faint" quiet />
        <Rate label={labels.after} arm={after} color={BAR[kind]} quiet={kind === "unreliable"} />
      </div>
      <div className="flex flex-col gap-1 lg:justify-center">
        <p className={cn("text-sm font-semibold", DIFFERENCE[kind])} data-gain={kind}>
          {headline}
        </p>
        <p className="text-ui text-fg-muted">{text}</p>
        {cost ? (
          <p className="text-ui text-fg-muted" data-cost={cost.isMuchMore ? "warning" : "ok"}>
            {cost.isMuchMore ? <StatusDot tone="warning" label={cost.text} /> : cost.text}
          </p>
        ) : null}
        <p className="text-xs text-fg-subtle" data-against="">
          {against}
        </p>
      </div>
    </div>
  );
}

function Rate({
  label,
  arm: { passRate, passed, scored },
  color,
  quiet,
}: {
  label: string;
  arm: ArmView;
  color: string;
  quiet: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-rate="">
      <p className="text-xs text-fg-subtle">{label}</p>
      <p className={cn("numeral-lg", quiet ? "text-fg-muted" : "text-fg")}>
        {formatPercent(passRate)}
      </p>
      <span aria-hidden className="h-2 overflow-hidden rounded-full bg-mark-track">
        <span
          className={cn("block h-full rounded-full", color)}
          style={{ width: `${(passRate ?? 0) * 100}%` }}
        />
      </span>
      <p className="text-xs text-fg-muted tabular-nums">
        {passed} of {scored} cases passed
      </p>
    </div>
  );
}
