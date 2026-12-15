import { Badge } from "@ratel/design-system/badge";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { ToolPin } from "@ratel/design-system/entity";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import { ArrowLeft, ArrowUpRight, MessageSquare, Search, Wrench } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import { problemLabel } from "@/lib/readings/trace-problems/copy";
import { formatDuration, formatInteger } from "@/lib/synthesis/traces/v2/format";
import type { SessionIssueMarks } from "@/lib/views/health/session-issues/session-marks";
import {
  type StoryLine,
  type StoryStep,
  storyLines,
} from "@/lib/views/health/session-issues/session-story";
import { formatArgBytes } from "./copy";
import { whatHappened } from "./story-copy";

/**
 * A session told around an issue, on Session issues' own page: what happened
 * in a few sentences, then the session in order (what the user asked when the
 * agent sends it, what the agent searched for in its own words, each call
 * and what it returned), the issue's steps marked and the rest folded. Each
 * call opens its raw event as the SDK sent it, and a step with a trace opens
 * that run's conversation in Traces. Server-safe.
 */

/** A call's raw event on the SDK events list, opened. */
export const rawEventHref = (projectId: string, eventId: string): string =>
  `${projectSettingsRoot(projectId)}/developer?event=${encodeURIComponent(eventId)}`;
/** The run a step belongs to, in Traces, where its conversation is. */
export const traceRunHref = (projectId: string, traceId: string): string =>
  `/project/${encodeURIComponent(projectId)}/traces/${encodeURIComponent(traceId)}`;

const clock = (at: number): string => new Date(at).toISOString().slice(11, 19);
const LINK =
  "inline-flex items-center gap-0.5 rounded-sm text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus";

function Links({ projectId, step }: { projectId: string; step: StoryStep }) {
  return (
    <span className="flex shrink-0 items-center gap-3">
      {step.traceId ? (
        <Link href={traceRunHref(projectId, step.traceId)} className={LINK} data-story-trace="">
          Conversation
          <ArrowUpRight aria-hidden className="size-3" />
        </Link>
      ) : null}
      {step.kind === "call" ? (
        <Link href={rawEventHref(projectId, step.id)} className={LINK} data-story-event="">
          Event
          <ArrowUpRight aria-hidden className="size-3" />
        </Link>
      ) : null}
    </span>
  );
}

function Said({ icon, who, children }: { icon: ReactNode; who: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-1 items-start gap-2">
      <span className="mt-0.5 shrink-0 text-fg-subtle">{icon}</span>
      <span className="flex min-w-0 flex-col gap-1">
        <span className="text-xs text-fg-subtle">{who}</span>
        {children}
      </span>
    </span>
  );
}

function Step({
  projectId,
  step,
  names,
}: {
  projectId: string;
  step: StoryStep;
  names: Record<string, string>;
}) {
  const issue = step.kind !== "ask" && step.issue;
  return (
    <li
      data-story-step={step.kind}
      data-story-issue={issue ? "true" : undefined}
      className={cn(
        "flex items-start gap-3 border-b border-line px-3 py-2.5 text-ui last:border-b-0",
        issue && "bg-selected shadow-[inset_2px_0_0_var(--ds-accent-mark)]",
      )}
    >
      <span className="w-16 shrink-0 pt-0.5 font-mono text-xs text-fg-subtle tabular-nums">
        {clock(step.at)}
      </span>
      {step.kind === "ask" ? (
        <Said icon={<MessageSquare aria-hidden className="size-4" />} who="User asked">
          <p className="break-words whitespace-pre-wrap text-fg">{step.text}</p>
        </Said>
      ) : step.kind === "search" ? (
        <Said icon={<Search aria-hidden className="size-4" />} who="Agent searched for a tool">
          <p className="break-words text-fg">
            {step.query ? `“${step.query}”` : "No query was sent."}
          </p>
          {step.hits.length > 0 ? (
            <span className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
              Found
              {step.hits.map((hit) => (
                <ToolPin key={hit} name={names[hit] ?? hit} className="max-w-48" />
              ))}
            </span>
          ) : null}
        </Said>
      ) : (
        <Said
          icon={<Wrench aria-hidden className="size-4" />}
          who={`Agent called a tool${step.argsBytes ? `, with ${formatArgBytes(step.argsBytes)} of arguments` : ""}`}
        >
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <ToolPin name={names[step.toolId] ?? step.toolId} className="max-w-60" />
            {step.outcome === "error" ? (
              <>
                <Badge tone="danger">
                  Failed{step.tookMs !== null ? ` in ${formatDuration(step.tookMs)}` : ""}
                </Badge>
                <span className="min-w-0 font-mono text-xs break-words text-fg">
                  {step.error || "No message"}
                </span>
              </>
            ) : step.outcome === "unfinished" ? (
              <Badge tone="warning">No answer</Badge>
            ) : (
              <span className="text-xs text-fg-muted">
                Worked{step.tookMs !== null ? ` in ${formatDuration(step.tookMs)}` : ""}
              </span>
            )}
          </span>
        </Said>
      )}
      <Links projectId={projectId} step={step} />
      {issue ? <span className="sr-only">, part of the issue</span> : null}
    </li>
  );
}

export interface IssueStoryProps {
  projectId: string;
  marks: SessionIssueMarks;
  /** The issue on the Session issues page. */
  backHref: string;
  names: Record<string, string>;
}

export function IssueStory({ projectId, marks, backHref, names }: IssueStoryProps) {
  const back = (
    <Link
      href={backHref}
      className={buttonVariants({ variant: "secondary", size: "sm" })}
      data-story-back=""
    >
      <ArrowLeft aria-hidden className="size-3.5" />
      Back to the issue
    </Link>
  );
  if (marks.state === "example") {
    // Read across sessions: this session is one of the issue's examples, shown whole, none marked.
    const lines = marks.steps.map((step) => ({ step }));
    return (
      <div className="flex flex-col gap-6" data-story="example" data-story-kind={marks.kind}>
        <Callout title={problemLabel({ kind: marks.kind })} action={back}>
          <p className="text-sm text-fg" data-story-example="">
            One of this issue&apos;s examples. The issue is read across many sessions, so no single
            call of this one is marked: the whole session is shown.
          </p>
        </Callout>
        <StorySteps
          projectId={projectId}
          lines={lines}
          names={names}
          asked={marks.steps.some((step) => step.kind === "ask")}
          description={`All ${formatInteger(lines.length)} ${lines.length === 1 ? "step" : "steps"} of the session. Times are UTC.`}
        />
      </div>
    );
  }
  if (marks.state !== "found") {
    return (
      <div data-story={marks.state}>
        {marks.state === "unavailable" ? (
          <Callout tone="warning" title="Couldn't read this session's events" action={back}>
            Try again in a moment.
          </Callout>
        ) : (
          <Callout title="This issue is not in this session" action={back}>
            None of this session&apos;s calls around that time belong to it.
          </Callout>
        )}
      </div>
    );
  }
  const lines = storyLines(marks.steps);
  const marked = marks.steps.filter((step) => step.kind !== "ask" && step.issue).length;
  const asked = marks.steps.some((step) => step.kind === "ask");
  const sentence = whatHappened(marks.kind, marks.steps);
  return (
    <div
      className="flex flex-col gap-6"
      data-story="found"
      data-story-kind={marks.kind}
      data-story-marked={marked}
    >
      <Callout
        title={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {problemLabel(marks)}
            {marks.toolIds.map((toolId) => (
              <ToolPin
                key={toolId}
                name={names[toolId] ?? toolId}
                className="max-w-60 font-normal"
              />
            ))}
          </span>
        }
        action={back}
      >
        {sentence ? (
          <p className="text-sm text-fg" data-story-sentence="">
            {sentence}
          </p>
        ) : null}
      </Callout>
      <StorySteps
        projectId={projectId}
        lines={lines}
        names={names}
        asked={asked}
        description={`The ${formatInteger(marked)} ${marked === 1 ? "step" : "steps"} of the issue are marked, with the steps around them. Times are UTC.`}
      />
    </div>
  );
}

/** The session's steps in order, folded runs counted, and why no message shows when none does. */
function StorySteps({
  projectId,
  lines,
  names,
  asked,
  description,
}: {
  projectId: string;
  lines: readonly StoryLine[];
  names: Record<string, string>;
  asked: boolean;
  description: string;
}) {
  return (
    <Section title="What happened, in order" description={description}>
      <ol className="flex flex-col rounded-lg border border-line" data-story-steps={lines.length}>
        {lines.map((line, index) =>
          "folded" in line ? (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: a session's steps never change their order
              key={`folded-${index}`}
              className="border-b border-line px-3 py-1.5 text-xs text-fg-subtle last:border-b-0"
            >
              {formatInteger(line.folded)} other {line.folded === 1 ? "step" : "steps"}
            </li>
          ) : (
            <Step
              key={`${line.step.kind}-${line.step.id}`}
              projectId={projectId}
              step={line.step}
              names={names}
            />
          ),
        )}
      </ol>
      {asked ? null : (
        <p className="text-xs text-fg-subtle" data-story-no-messages="">
          This agent sends its searches and tool calls, not its messages, so what the user asked and
          what the agent answered are not in these traces. Send model calls over OpenTelemetry to
          see the conversation here.
        </p>
      )}
    </Section>
  );
}
