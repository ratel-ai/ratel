"use client";

import { Badge, type Tone } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { Disclosure } from "@ratel/design-system/disclosure";
import { ChevronRight, CircleAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { RunRow, VersionRow } from "@/lib/views/sandboxes/page-model";
import { replyTextOf, replyViewOf } from "@/lib/views/sandboxes/playground-chat";
import { expectedOutputOf } from "@/lib/views/sandboxes/run-form";
import { SaveAsEvalCase } from "../../evals/SaveAsEvalCase";
import { VersionName } from "../VersionName";
import {
  Fact,
  formatSeconds,
  formatUsd,
  type LaneIndex,
  LaneMark,
  preview,
  RunningRow,
  show,
} from "./chat";

type ToolCall = NonNullable<RunRow["result"]>["toolCalls"][number];

const FAILED: Partial<Record<RunRow["status"], { label: string; tone: Tone }>> = {
  failed: { label: "Agent failed", tone: "danger" },
  infra_error: { label: "Infrastructure error", tone: "warning" },
  timed_out: { label: "Timed out", tone: "warning" },
};
/** The mode of a tool call, by the source of its result. */
const MODE = {
  real: { label: "Live", tone: "neutral" },
  fixture: { label: "Recorded", tone: "info" },
  fake: { label: "Simulated", tone: "accent" },
} as const;

/**
 * The answer of one lane to one turn: the lane and its version, one folded row of tool calls, the
 * answer, then its numbers and actions (the trace, save as an eval case, the run details).
 */
export function Reply({
  projectId,
  lane,
  showLane,
  run,
  version,
  withId = false,
  byCommit = false,
  canSave,
}: {
  projectId: string;
  lane: LaneIndex;
  showLane: boolean;
  run: RunRow;
  version: VersionRow | undefined;
  /** Show the short version id: another version of the list has the same name. */
  withId?: boolean;
  /** Name the version by its commit: a newer version of its origin carries the branch. */
  byCommit?: boolean;
  canSave: boolean;
}) {
  const { result } = run;
  const usage = result?.usage;
  const failed = FAILED[run.status];
  const answered = replyTextOf(run) !== null;
  const view = answered ? replyViewOf(result?.output) : null;
  const active = run.status === "queued" || run.status === "running";
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2 text-xs text-fg-subtle">
        {showLane ? <LaneMark lane={lane} /> : null}
        {version ? (
          <VersionName
            version={version}
            withId={withId}
            byCommit={byCommit}
            className="max-w-full"
          />
        ) : (
          <span className="truncate font-mono">{run.versionId.slice(0, 8)}</span>
        )}
        {failed ? <Badge tone={failed.tone}>{failed.label}</Badge> : null}
      </div>
      {result && result.toolCalls.length > 0 ? <ToolCalls calls={result.toolCalls} /> : null}
      {active ? (
        <RunningRow since={run.startedAt ?? run.createdAt} queued={run.status === "queued"} />
      ) : null}
      {view?.text ? (
        <div className="text-ui leading-relaxed whitespace-pre-wrap break-words text-fg">
          {view.text}
        </div>
      ) : null}
      {view && view.images.length > 0 ? (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {view.images.map((src) => (
            <li key={src}>
              <a href={src} target="_blank" rel="noreferrer" className="block">
                {/* biome-ignore lint/performance/noImgElement: any host an agent answers with; next/image needs each one configured */}
                <img
                  src={src}
                  alt=""
                  loading="lazy"
                  className="aspect-square w-full rounded-md border border-line bg-rail object-cover"
                />
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {view && !view.text && view.images.length === 0 ? (
        <pre className="max-h-96 overflow-auto rounded-md border border-line bg-rail p-3 font-mono text-xs whitespace-pre-wrap text-fg">
          {replyTextOf(run)}
        </pre>
      ) : null}
      {result?.error ? (
        <p className="rounded-md border border-danger/40 bg-danger-subtle px-3 py-2 font-mono text-xs whitespace-pre-wrap text-danger">
          {result.error.type}: {result.error.message}
        </p>
      ) : failed && run.reason ? (
        <p className="text-ui text-fg-muted">{run.reason}</p>
      ) : null}
      {!active ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          {usage ? (
            <>
              <Fact label="Time" value={formatSeconds(usage.durationMs)} />
              {usage.costUsd !== undefined ? (
                <Fact label="Cost" value={formatUsd(usage.costUsd)} />
              ) : null}
              {usage.inputTokens !== undefined || usage.outputTokens !== undefined ? (
                <Fact
                  label="Tokens"
                  value={`${usage.inputTokens ?? 0} in · ${usage.outputTokens ?? 0} out`}
                />
              ) : null}
            </>
          ) : null}
          <span className="ml-auto flex items-center gap-3">
            {run.traceId ? (
              <Link
                href={`/project/${projectId}/traces/${run.traceId}`}
                className="text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg-muted"
              >
                Trace
              </Link>
            ) : null}
            {canSave && result?.status === "completed" ? (
              <SaveAsEvalCase
                projectId={projectId}
                label="Save as eval case"
                source={{
                  traceId: run.traceId,
                  name: caseNameOf(run.input),
                  content: { input: run.input, expectedOutput: expectedOutputOf(result.output) },
                }}
              />
            ) : null}
          </span>
        </div>
      ) : null}
      {!active ? (
        <Disclosure title="Run details" className="-ml-1">
          <div className="flex flex-col gap-2">
            <pre className="max-h-60 overflow-auto rounded-md border border-line bg-rail p-3 font-mono text-xs whitespace-pre-wrap text-fg-muted">
              {JSON.stringify({ input: run.input, params: run.params }, null, 2)}
            </pre>
            {view?.raw && (view.text || view.images.length > 0) ? (
              <pre className="max-h-60 overflow-auto rounded-md border border-line bg-rail p-3 font-mono text-xs whitespace-pre-wrap text-fg-muted">
                {replyTextOf(run)}
              </pre>
            ) : null}
            {run.logs ? (
              <pre className="max-h-60 overflow-auto rounded-md border border-line bg-rail p-3 font-mono text-xs whitespace-pre-wrap text-fg-muted">
                {run.logs}
              </pre>
            ) : null}
          </div>
        </Disclosure>
      ) : null}
    </div>
  );
}

/** One folded row, "Ran N tools", that opens to each call with its arguments and its result. */
function ToolCalls({ calls }: { calls: ToolCall[] }) {
  const [open, setOpen] = useState(false);
  const errors = calls.filter((call) => call.error).length;
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="flex items-center gap-1.5 self-start rounded-md py-0.5 pr-2 text-ui text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        Ran {calls.length} {calls.length === 1 ? "tool" : "tools"}
        <span className="truncate font-mono text-xs text-fg-subtle">
          {calls.map((call) => call.name).join(" → ")}
        </span>
        {errors > 0 ? (
          <span className="flex items-center gap-1 text-danger">
            <CircleAlert className="size-3.5" aria-hidden />
            {errors} {errors === 1 ? "error" : "errors"}
          </span>
        ) : null}
      </button>
      {open ? (
        <ol className="ml-1.5 flex flex-col gap-2 border-l border-line pl-3">
          {calls.map((call, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the calls of a run never change their order
            <li key={index} className="flex min-w-0 flex-col gap-1">
              <div className="flex items-center gap-2">
                <code className="font-mono text-xs text-fg">{call.name}</code>
                <Badge tone={MODE[call.source].tone}>{MODE[call.source].label}</Badge>
                {call.durationMs !== undefined ? (
                  <span className="ml-auto text-xs text-fg-subtle">
                    {formatSeconds(call.durationMs)}
                  </span>
                ) : null}
              </div>
              <code className="font-mono text-xs break-all text-fg-muted">
                {show(call.arguments)} →{" "}
                <span className={call.error ? "text-danger" : undefined}>
                  {call.error ?? show(call.result)}
                </span>
              </code>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function caseNameOf(input: unknown): string {
  const text = preview(input).replace(/\s+/g, " ").trim();
  return text ? `From a run: ${text.slice(0, 60)}` : "From a run";
}
