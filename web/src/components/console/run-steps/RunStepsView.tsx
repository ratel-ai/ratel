import { cn } from "@ratel/design-system/cn";
import { Disclosure } from "@ratel/design-system/disclosure";
import { DIM_FOR_REGION, PENDING_REGION } from "@ratel/design-system/pending-reach";
import { Section } from "@ratel/design-system/section";
import { StatRow } from "@ratel/design-system/stat-row";
import { Callout, EmptyState } from "@ratel/design-system/states";
import { NounTitle } from "@/components/console/health/v2/NounTitle";
import { RunStepsStrip } from "@/components/console/run-steps/RunStepsStrip";
import { SequencesTable, StepsTable } from "@/components/console/run-steps/RunStepsTables";
import { plural } from "@/components/console/sentiment/copy";
import { TaskFlowDiagram } from "@/components/console/tasks/TaskFlowDiagram";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { RunStepsModel } from "@/lib/views/run-steps/model";
import { formatCount, formatMs, formatShare } from "@/lib/views/tasks/format";

/**
 * Tasks › By steps (ADR-0020): today's tasks group runs by the tools they call;
 * this view groups every turn by all the steps its trace shows (model calls, tool calls, searches,
 * agent steps, any other span), so a pipeline, a chat and an MCP server read the same way. The
 * open sequence's steps as a line of pins with each step's fail rate, retries and time; how turns
 * move between steps as a task's diagram draws it; the common sequences; and every step. No
 * project kind, and nothing asked for that the spans do not show. Names and numbers only.
 */

export const RUN_STEPS_DESCRIPTION =
  "Every turn grouped by the steps its trace shows: model calls, tool calls, searches, agent steps and any other step.";

export function RunStepsView({
  model,
  now,
  selected,
}: {
  model: RunStepsModel;
  now: string;
  selected: number;
}) {
  return <Body model={model} now={now} selected={selected} />;
}

function Body({ model, now, selected }: { model: RunStepsModel; now: string; selected: number }) {
  if (model.state === "unavailable") {
    return (
      <Callout tone="danger" title="Couldn't load the steps">
        Try again in a moment. Traces still show every run.
      </Callout>
    );
  }
  if (model.state === "not_read") {
    return (
      <EmptyState
        emblem
        title="Not read yet"
        description="Steps show up after the next reading of your project's traces."
      />
    );
  }
  if (model.state === "empty") {
    return (
      <EmptyState
        emblem
        title="No runs in the last reading"
        description="Steps show up once your project sends traces."
      />
    );
  }
  const open = model.shapes[selected] ?? model.shapes[0];
  return (
    <div className={cn("flex flex-col gap-8", PENDING_REGION)}>
      <StatRow
        stats={[
          {
            label: "Turns",
            value: formatCount(model.runs),
            hint:
              model.conversations !== null
                ? `in ${plural(model.conversations, "conversation", "conversations")} · read ${formatRelativeTime(model.readAt, now)}`
                : `read ${formatRelativeTime(model.readAt, now)}`,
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
          className={DIM_FOR_REGION}
          title={<NounTitle noun="task">Steps</NounTitle>}
          actions={
            <span className="text-xs text-fg-muted">
              {plural(open.runs, "turn", "turns")}
              {open.conversations !== null
                ? ` in ${plural(open.conversations, "conversation", "conversations")}`
                : ""}{" "}
              · finish {formatShare(open.finishShare)} · {formatMs(open.medianMs)} typical
            </span>
          }
        >
          <RunStepsStrip steps={open.steps} />
          {model.diagram.arrows.length > 0 ? (
            <Disclosure
              title="How turns move between steps"
              hint={plural(model.diagram.arrows.length, "hop", "hops")}
            >
              <TaskFlowDiagram runs={model.runs} layout={model.diagram} />
            </Disclosure>
          ) : null}
        </Section>
      ) : null}
      <Section
        title="Common sequences"
        description="Turns with the same steps in the same order. Open one to see its steps."
      >
        <SequencesTable projectId={model.projectId} shapes={model.shapes} selected={selected} />
      </Section>
      <Section
        title="Every step"
        description="All turns, busiest step first. Own time leaves out the steps inside a step."
      >
        <StepsTable steps={model.steps} />
      </Section>
    </div>
  );
}
