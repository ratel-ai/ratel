import { Disclosure } from "@ratel/design-system/disclosure";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Section } from "@ratel/design-system/section";
import { StatRow } from "@ratel/design-system/stat-row";
import { Callout, EmptyState } from "@ratel/design-system/states";
import { FlowSteps } from "@/components/console/flows/FlowSteps";
import { FlowsTable, StepsTable } from "@/components/console/flows/FlowsTables";
import { NounTitle } from "@/components/console/health/v2/NounTitle";
import { plural } from "@/components/console/sentiment/copy";
import { TaskFlowDiagram } from "@/components/console/tasks/TaskFlowDiagram";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { FlowsPageModel } from "@/lib/views/flows/model";
import { formatCount, formatMs, formatShare } from "@/lib/views/tasks/format";

/**
 * Flows (RAT-1787): every run of the project as steps, whatever its spans show. The common flows
 * as a table; the open one's steps as a line of pins with each step's fail rate, retries and
 * typical time; how runs move between steps as the Tasks page draws it; and every step. No
 * project kind, and nothing asked for that the spans do not show. Names and numbers only.
 */

export const FLOWS_DESCRIPTION =
  "Every run as the steps its traces show, grouped by conversation, or by trace without one.";

export function FlowsView({
  model,
  now,
  selected,
}: {
  model: FlowsPageModel;
  now: string;
  selected: number;
}) {
  return (
    <Page>
      <PageHeader title="Flows" description={FLOWS_DESCRIPTION} />
      <PageBody>
        <Body model={model} now={now} selected={selected} />
      </PageBody>
    </Page>
  );
}

function Body({ model, now, selected }: { model: FlowsPageModel; now: string; selected: number }) {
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
  const open = model.shapes[selected] ?? model.shapes[0];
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
            hint: "ended without an error",
          },
          { label: "Steps", value: formatCount(model.steps.length) },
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
      {open ? (
        <Section
          title={<NounTitle noun="flow">Steps</NounTitle>}
          actions={
            <span className="text-xs text-fg-muted">
              {plural(open.runs, "run", "runs")} · finish {formatShare(open.finishShare)} ·{" "}
              {formatMs(open.medianMs)} typical
            </span>
          }
        >
          <FlowSteps steps={open.steps} />
          {model.diagram.arrows.length > 0 ? (
            <Disclosure
              title="How runs move between steps"
              hint={plural(model.diagram.arrows.length, "hop", "hops")}
            >
              <TaskFlowDiagram runs={model.runs} layout={model.diagram} />
            </Disclosure>
          ) : null}
        </Section>
      ) : null}
      <Section
        title="Common flows"
        description="Runs with the same steps in the same order. Open one to see its steps."
      >
        <FlowsTable projectId={model.projectId} shapes={model.shapes} selected={selected} />
      </Section>
      <Section title="Every step" description="All runs, busiest step first.">
        <StepsTable steps={model.steps} />
      </Section>
    </>
  );
}
