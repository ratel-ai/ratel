import { DotMeter } from "@ratel/design-system/dot-matrix";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Section } from "@ratel/design-system/section";
import { StatRow } from "@ratel/design-system/stat-row";
import { Callout, EmptyState } from "@ratel/design-system/states";
import { ArrowRight, Timer } from "lucide-react";
import { KindIcon } from "@/components/console/tasks/kind-icons";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { FlowShapeView, FlowStepView, FlowsPageModel } from "@/lib/views/flows/model";
import { formatCount, formatMs, formatShare } from "@/lib/views/tasks/format";

/**
 * Flows (RAT-1787): every run of the project as steps, whatever its spans show. The commonest
 * flows with each step's fail rate, retries and typical time; how runs move between steps; and
 * every step. No project kind and no "send us content": the page only shows the step types the
 * spans hold. Names and numbers only.
 */

export const FLOWS_DESCRIPTION =
  "Every run as the steps its traces show, grouped by conversation (or by trace without one): model calls, tool calls, searches, agent steps and any other step.";

export function FlowsView({ model, now }: { model: FlowsPageModel; now: string }) {
  return (
    <Page>
      <PageHeader title="Flows" description={FLOWS_DESCRIPTION} />
      <PageBody wide>
        <Body model={model} now={now} />
      </PageBody>
    </Page>
  );
}

function Body({ model, now }: { model: FlowsPageModel; now: string }) {
  if (model.state === "unavailable") {
    return (
      <Callout tone="danger" title="Couldn't load flows">
        Try again in a moment. Traces still show every run.
      </Callout>
    );
  }
  if (model.state === "not_read") {
    return (
      <EmptyState
        emblem
        title="Not read yet"
        description="Flows show up after the next reading of your project's traces."
      />
    );
  }
  if (model.state === "empty") {
    return (
      <EmptyState
        emblem
        title="No runs in the last reading"
        description="Flows show up once your project sends traces."
      />
    );
  }
  return (
    <>
      <StatRow
        stats={[
          {
            label: "Runs",
            value: formatCount(model.runs),
            hint: `read ${formatRelativeTime(model.readAt, now)}`,
          },
          {
            label: "Finish rate",
            value: formatShare(model.finishShare),
            hint: "the run ended without an error",
          },
          { label: "Steps seen", value: formatCount(model.steps.length) },
          {
            label: "Kinds of step",
            value: formatCount(model.kinds.length),
            hint: model.kinds.map((k) => k.label).join(", "),
          },
        ]}
      />
      {model.truncated ? (
        <Callout tone="info" title="A busy window">
          This reading read the newest spans of the window only.
        </Callout>
      ) : null}
      <Section title="Common flows" description="Runs with the same steps in the same order.">
        <ol className="flex flex-col gap-4">
          {model.shapes.map((shape) => (
            <ShapeCard key={shape.title} shape={shape} />
          ))}
        </ol>
      </Section>
      {model.hops.length > 0 ? (
        <Section
          title="How runs move between steps"
          description="Each hop, with the share of runs leaving its first step that took it."
        >
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-fg-muted">
              <tr>
                <th className="py-1 font-normal">From</th>
                <th className="py-1 font-normal">To</th>
                <th className="py-1 text-right font-normal">Runs</th>
                <th className="py-1 text-right font-normal">Share</th>
              </tr>
            </thead>
            <tbody>
              {model.hops.map((hop) => (
                <tr key={`${hop.from.key}>${hop.to.key}`} className="border-t border-line">
                  <td className="py-1.5">
                    <StepName step={hop.from} />
                  </td>
                  <td className="py-1.5">
                    <StepName step={hop.to} />
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{formatCount(hop.runs)}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatShare(hop.shareOfFrom)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ) : null}
      <Section title="Every step" description="All runs, busiest step first.">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-fg-muted">
            <tr>
              <th className="py-1 font-normal">Step</th>
              <th className="py-1 text-right font-normal">Calls</th>
              <th className="py-1 text-right font-normal">Fail</th>
              <th className="py-1 text-right font-normal">Retries</th>
              <th className="py-1 text-right font-normal">Typical time</th>
            </tr>
          </thead>
          <tbody>
            {model.steps.map((step) => (
              <tr key={step.key} className="border-t border-line">
                <td className="py-1.5">
                  <StepName step={step} />
                </td>
                <td className="py-1.5 text-right tabular-nums">{formatCount(step.calls)}</td>
                <td className="py-1.5 text-right tabular-nums">{formatShare(step.failureShare)}</td>
                <td className="py-1.5 text-right tabular-nums">{formatCount(step.retries)}</td>
                <td className="py-1.5 text-right tabular-nums">{formatMs(step.medianMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </>
  );
}

function ShapeCard({ shape }: { shape: FlowShapeView }) {
  return (
    <li className="flex flex-col gap-3 rounded-lg border border-line p-4">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
        <span className="text-fg tabular-nums">
          {formatCount(shape.runs)} {shape.runs === 1 ? "run" : "runs"}
        </span>
        <span className="text-fg-muted">{formatShare(shape.runShare)} of all runs</span>
        <span className="text-fg-muted">
          finish <span className="text-fg tabular-nums">{formatShare(shape.finishShare)}</span>
        </span>
        <span className="inline-flex items-center gap-1 text-fg-muted">
          <KindIcon icon={Timer} />
          <span className="text-fg tabular-nums">{formatMs(shape.medianMs)}</span> typical run
        </span>
      </div>
      <ol aria-label="Steps, in order" className="flex flex-wrap items-start gap-2">
        {shape.steps.map((step, index) => (
          <li key={`${step.key}-${index}`} className="flex items-start gap-2">
            {index > 0 ? <ArrowRight aria-hidden className="mt-2 size-4 text-fg-muted" /> : null}
            <ShapeStep step={step} />
          </li>
        ))}
      </ol>
    </li>
  );
}

function ShapeStep({ step }: { step: FlowStepView }) {
  const share = step.failureShare ?? 0;
  return (
    <div className="flex min-w-36 flex-col gap-1.5 rounded-md border border-line px-3 py-2">
      <StepName step={step} />
      <dl className="flex flex-col gap-1 text-xs text-fg-muted">
        <div className="flex items-center gap-2">
          <dt className="sr-only">Fails</dt>
          <dd className="flex items-center gap-2">
            <DotMeter
              value={share}
              cells={10}
              tone={step.failures > 0 ? "danger" : "neutral"}
              label={`Fails ${formatShare(share)} of its calls`}
            />
            <span>
              <span className="text-fg tabular-nums">{formatShare(share)}</span> fail
            </span>
          </dd>
        </div>
        <div className="flex items-center gap-3">
          <dt className="sr-only">Retries</dt>
          <dd>
            <span className="text-fg tabular-nums">{formatCount(step.retries)}</span>{" "}
            {step.retries === 1 ? "retry" : "retries"}
          </dd>
          <dt className="sr-only">Typical time</dt>
          <dd className="text-fg tabular-nums">{formatMs(step.medianMs)}</dd>
        </div>
      </dl>
    </div>
  );
}

function StepName({ step }: { step: FlowStepView }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate text-fg">{step.label}</span>
      <span className="text-xs text-fg-muted">{step.kindLabel}</span>
    </span>
  );
}
