"use client";

import { Badge, type Tone } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Section } from "@ratel/design-system/section";
import { Plus, SquarePen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { backgroundRead } from "@/lib/console/background-read";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import { runsByName } from "@/lib/views/sandboxes/domain/by-name";
import type { RunRow, VersionRow } from "@/lib/views/sandboxes/page-model";
import {
  composerKindOf,
  earlierTurnsOf,
  type TurnRun,
  turnInputOf,
} from "@/lib/views/sandboxes/playground-chat";
import {
  type ParamDraft,
  type PlaygroundPreset,
  paramDraftOf,
  paramsOfDraft,
} from "@/lib/views/sandboxes/run-form";
import { olderOfOriginIds, repeatedVersionIds } from "@/lib/views/sandboxes/version-label";
import { Composer } from "./playground/Composer";
import { type LaneIndex, LaneMark, preview, UserMessage } from "./playground/chat";
import { LaneSettings } from "./playground/LaneSettings";
import { Reply } from "./playground/Reply";
import { TurnDiff } from "./playground/TurnDiff";
import { VersionName } from "./VersionName";

const POLL_MS = 1_500;
const STATUS: Record<RunRow["status"], { label: string; tone: Tone }> = {
  queued: { label: "Queued", tone: "neutral" },
  running: { label: "Running", tone: "info" },
  completed: { label: "Completed", tone: "success" },
  failed: { label: "Agent failed", tone: "danger" },
  infra_error: { label: "Infrastructure error", tone: "warning" },
  timed_out: { label: "Timed out", tone: "warning" },
};

type Lane = { versionId: string; params: ParamDraft; errors: Record<string, string> };
/** What a lane holds for a turn: its run, why it did not start, a start in flight, or nothing. */
type Cell = { runId: string } | { error: string } | "starting" | null;
type Turn = { id: number; text: string; cells: Cell[] };

/**
 * The Playground of one sandbox, as a chat. Each lane is a version with its params; one composer
 * sends every message to each lane, and each lane keeps its own answers as the earlier turns of
 * the next message (`input.messages`). With two lanes, each turn shows the answers side by side
 * and how B differs from A, with the link to the comparison of the two traces.
 */
export function SandboxPlayground({
  projectId,
  versions,
  runs,
  preset = null,
  configured,
  canSaveCases = false,
  now,
}: {
  projectId: string;
  versions: VersionRow[];
  /** The latest runs of the sandbox: an empty chat offers to continue one. */
  runs: RunRow[];
  /** The version and the params to start with. A version that is not ready is ignored. */
  preset?: PlaygroundPreset | null;
  configured: boolean;
  canSaveCases?: boolean;
  now: string;
}) {
  const ready = versions.filter((version) => version.status === "ready");
  // Over every push, not only the ready ones, so that a version has one name in each part here.
  const older = olderOfOriginIds(versions);
  const presetVersion = ready.find((candidate) => candidate.id === preset?.versionId);
  const laneOf = (version: VersionRow | undefined, given?: Record<string, unknown>): Lane => ({
    versionId: version?.id ?? "",
    params: version ? paramDraftOf(version.spec.params, given) : {},
    errors: {},
  });
  const [lanes, setLanes] = useState<Lane[]>(() => [
    laneOf(
      presetVersion ?? ready.find(runsByName) ?? ready[0],
      presetVersion ? preset?.params : undefined,
    ),
  ]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [byId, setById] = useState<Record<string, RunRow>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const nextTurn = useRef(0);
  const end = useRef<HTMLDivElement>(null);

  const versionOf = (lane: Lane) =>
    ready.find((candidate) => candidate.id === lane.versionId) ?? ready[0];
  const runOf = (cell: Cell) =>
    cell && typeof cell === "object" && "runId" in cell ? byId[cell.runId] : undefined;
  const isActive = (run: RunRow | undefined) =>
    run?.status === "queued" || run?.status === "running";
  const busy = turns.some((turn) =>
    turn.cells.some((cell) => cell === "starting" || isActive(runOf(cell))),
  );
  const activeIds = Object.values(byId)
    .filter(isActive)
    .map((run) => run.runId)
    .sort()
    .join(",");

  useEffect(() => {
    if (!activeIds) return;
    const timer = setInterval(async () => {
      const fetched = await Promise.all(
        activeIds.split(",").map((runId) =>
          backgroundRead(async () => {
            const response = await fetch(
              `/api/projects/${projectId}/sandboxes/runs/${runId}`,
            ).catch(() => null);
            return response?.ok ? ((await response.json()) as RunRow) : null;
          }),
        ),
      );
      setById((current) => {
        const next = { ...current };
        for (const run of fetched) if (run) next[run.runId] = run;
        return next;
      });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [activeIds, projectId]);

  // A new turn scrolls the chat to its end, as a chat does.
  const count = turns.length;
  useEffect(() => {
    if (count > 0) end.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [count]);

  const first = lanes[0];
  const firstVersion = first ? versionOf(first) : undefined;
  if (!first || !firstVersion) {
    return (
      <Section title="Playground">
        <p className="text-ui text-fg-muted">A run needs a version that is ready.</p>
      </Section>
    );
  }

  function historyOf(lane: number): TurnRun[] {
    return turns.flatMap((turn) => {
      const run = runOf(turn.cells[lane] ?? null);
      return run ? [{ text: turn.text, run }] : [];
    });
  }

  function updateLane(index: number, change: (lane: Lane) => Lane) {
    setLanes((current) => current.map((lane, at) => (at === index ? change(lane) : lane)));
  }

  async function send(text: string): Promise<boolean> {
    setProblem(null);
    const prepared = lanes.map((lane, index) => {
      const version = versionOf(lane);
      const params = paramsOfDraft(version?.spec.params ?? [], lane.params);
      const input = turnInputOf(version?.spec.inputExample, text, earlierTurnsOf(historyOf(index)));
      return { version, params, input };
    });
    setLanes((current) =>
      current.map((lane, index) => {
        const params = prepared[index]?.params;
        return { ...lane, errors: params && !params.ok ? params.errors : {} };
      }),
    );
    const failing = prepared.findIndex((entry) => !entry.params.ok);
    if (failing >= 0) {
      setProblem(
        lanes.length > 1
          ? `The params of lane ${failing === 0 ? "A" : "B"} need a fix.`
          : "The params need a fix.",
      );
      return false;
    }
    const refused = prepared.find((entry) => !entry.input.ok);
    if (refused && !refused.input.ok) {
      setProblem(refused.input.error);
      return false;
    }
    const id = nextTurn.current++;
    setTurns((current) => [...current, { id, text, cells: lanes.map(() => "starting") }]);
    const setCell = (lane: number, cell: Cell) =>
      setTurns((current) =>
        current.map((turn) =>
          turn.id === id
            ? { ...turn, cells: turn.cells.map((other, at) => (at === lane ? cell : other)) }
            : turn,
        ),
      );
    // The turn is in the chat: the draft clears now, and each lane fills its cell when its run starts.
    void Promise.all(
      prepared.map(async ({ version, params, input }, lane) => {
        if (!version || !params.ok || !input.ok) return;
        try {
          const response = await fetch(`/api/projects/${projectId}/sandboxes/runs`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              versionId: version.id,
              input: input.value,
              params: params.value,
            }),
          });
          const body = (await response.json()) as RunRow & { message?: string };
          if (!response.ok) {
            setCell(lane, { error: body.message ?? "The run did not start. Try again." });
            return;
          }
          setById((current) => ({ ...current, [body.runId]: body }));
          setCell(lane, { runId: body.runId });
        } catch {
          setCell(lane, { error: "The run did not start. Try again." });
        }
      }),
    );
    return true;
  }

  function addLane() {
    setTurns([]);
    setProblem(null);
    setLanes((current) => [...current.slice(0, 1), { ...first, errors: {} }]);
  }

  function removeLane() {
    setLanes((current) => current.slice(0, 1));
    setTurns((current) => current.map((turn) => ({ ...turn, cells: turn.cells.slice(0, 1) })));
  }

  function continueRun(run: RunRow) {
    const version = ready.find((candidate) => candidate.id === run.versionId);
    if (version) updateLane(0, () => laneOf(version, run.params));
    setById((current) => ({ ...current, [run.runId]: run }));
    setTurns([
      {
        id: nextTurn.current++,
        text: preview(run.input),
        cells: lanes.map((_, lane) => (lane === 0 ? { runId: run.runId } : null)),
      },
    ]);
  }

  const kind = composerKindOf(firstVersion.spec.inputExample);
  const example = exampleText(firstVersion.spec.inputExample, kind);
  const compare = lanes.length > 1;
  const laneIndexes = lanes.map((_, index) => index as LaneIndex);

  return (
    <Section
      title="Playground"
      description="Chat with a version of the agent. Each message runs it once in a new instance, with the earlier turns as input.messages. Add a lane to send the same messages to another version or other params."
      actions={
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setTurns([]);
            setProblem(null);
          }}
          disabled={busy || turns.length === 0}
        >
          <SquarePen aria-hidden />
          New chat
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {turns.length === 0 ? (
          <EmptyChat
            runs={runs}
            versions={versions}
            compare={compare}
            now={now}
            onContinue={busy ? undefined : continueRun}
          />
        ) : (
          <ol className="flex flex-col gap-6" aria-label="Chat">
            {turns.map((turn) => {
              const [a, b] = [runOf(turn.cells[0] ?? null), runOf(turn.cells[1] ?? null)];
              return (
                <li key={turn.id} className="flex flex-col gap-3">
                  <UserMessage>{turn.text}</UserMessage>
                  <div className={cn("grid gap-6", compare && "md:grid-cols-2")}>
                    {laneIndexes.map((lane) => (
                      <CellView
                        key={lane}
                        projectId={projectId}
                        lane={lane}
                        compare={compare}
                        cell={turn.cells[lane] ?? null}
                        run={runOf(turn.cells[lane] ?? null)}
                        versions={versions}
                        canSave={canSaveCases}
                      />
                    ))}
                  </div>
                  {compare && a && b && !isActive(a) && !isActive(b) ? (
                    <TurnDiff projectId={projectId} a={a} b={b} />
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
        <div ref={end} className="sticky bottom-0 z-10 bg-app pt-2 pb-4">
          <Composer
            key={kind.kind}
            kind={kind}
            example={example}
            tools={
              <>
                {lanes.map((lane, index) => {
                  const version = versionOf(lane);
                  if (!version) return null;
                  return (
                    <LaneSettings
                      // biome-ignore lint/suspicious/noArrayIndexKey: a lane is its place
                      key={index}
                      projectId={projectId}
                      lane={index as LaneIndex}
                      showLane={compare}
                      ready={ready}
                      older={older}
                      version={version}
                      params={lane.params}
                      errors={lane.errors}
                      disabled={busy}
                      now={now}
                      onVersion={(versionId) =>
                        updateLane(index, () =>
                          laneOf(ready.find((candidate) => candidate.id === versionId)),
                        )
                      }
                      onParam={(name, value) =>
                        updateLane(index, (current) => ({
                          ...current,
                          params: { ...current.params, [name]: value },
                          errors: Object.fromEntries(
                            Object.entries(current.errors).filter(([key]) => key !== name),
                          ),
                        }))
                      }
                      onRemove={index > 0 ? removeLane : undefined}
                    />
                  );
                })}
                {compare ? null : (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 rounded-full"
                    onClick={addLane}
                    disabled={busy}
                  >
                    <Plus aria-hidden />
                    {turns.length > 0 ? "Compare (new chat)" : "Compare"}
                  </Button>
                )}
              </>
            }
            empty={turns.length === 0}
            busy={busy}
            disabled={!configured}
            error={
              problem ??
              (configured ? null : "This server runs no sandbox: a message cannot start.")
            }
            onSend={send}
          />
        </div>
      </div>
    </Section>
  );
}

function CellView({
  projectId,
  lane,
  compare,
  cell,
  run,
  versions,
  canSave,
}: {
  projectId: string;
  lane: LaneIndex;
  compare: boolean;
  cell: Cell;
  run: RunRow | undefined;
  versions: VersionRow[];
  canSave: boolean;
}) {
  if (cell === null) {
    return (
      <p className="flex items-center gap-2 text-xs text-fg-subtle">
        {compare ? <LaneMark lane={lane} /> : null}
        Not sent to this lane.
      </p>
    );
  }
  if (cell === "starting") {
    return (
      <p className="flex items-center gap-2 text-ui text-fg-muted">
        {compare ? <LaneMark lane={lane} /> : null}
        Starting…
      </p>
    );
  }
  if ("error" in cell) {
    return (
      <p className="flex items-center gap-2 text-ui text-danger">
        {compare ? <LaneMark lane={lane} /> : null}
        {cell.error}
      </p>
    );
  }
  if (!run) return null;
  return (
    <Reply
      projectId={projectId}
      lane={lane}
      showLane={compare}
      run={run}
      version={versions.find((version) => version.id === run.versionId)}
      withId={repeatedVersionIds(versions, olderOfOriginIds(versions)).has(run.versionId)}
      byCommit={olderOfOriginIds(versions).has(run.versionId)}
      canSave={canSave}
    />
  );
}

/** An empty chat: the latest runs of the sandbox, each one click from going on as a chat. */
function EmptyChat({
  runs,
  versions,
  compare,
  now,
  onContinue,
}: {
  runs: RunRow[];
  versions: VersionRow[];
  compare: boolean;
  now: string;
  onContinue?: (run: RunRow) => void;
}) {
  const byId = new Map(versions.map((version) => [version.id, version]));
  const older = olderOfOriginIds(versions);
  return (
    <div className="flex flex-col gap-3">
      <p className="py-6 text-center text-ui text-fg-subtle">
        {compare
          ? "Each message goes to lane A and lane B. Their answers show side by side."
          : "Send a message. The answer of the agent shows here."}
      </p>
      {runs.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-fg-muted">Or go on from a recent run</h3>
          <ol className="divide-y divide-line rounded-md border border-line">
            {runs.map((run) => (
              <li key={run.runId}>
                <button
                  type="button"
                  disabled={!onContinue}
                  onClick={() => onContinue?.(run)}
                  className="flex w-full items-center gap-3 px-3 py-2 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
                >
                  <Badge tone={STATUS[run.status].tone}>{STATUS[run.status].label}</Badge>
                  <span className="min-w-0 flex-1 truncate text-ui text-fg">
                    {preview(run.input)}
                  </span>
                  <VersionName
                    // A version past the list keeps its id: the name needs its row.
                    version={
                      byId.get(run.versionId) ?? { id: run.versionId, commit: null, dirty: false }
                    }
                    byCommit={older.has(run.versionId)}
                    // A narrow screen keeps the input: the version is in the reply.
                    className="hidden max-w-[40%] shrink-0 text-xs sm:flex"
                  />
                  <span className="text-xs text-fg-faint">
                    {formatRelativeTime(run.createdAt, now)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  );
}

/** The example of `ratel.yaml` as the composer edits it. */
function exampleText(example: unknown, kind: ReturnType<typeof composerKindOf>): string {
  if (kind.kind === "text") return typeof example === "string" ? example : "";
  if (kind.kind === "field") return String((example as Record<string, unknown>)[kind.field]);
  return JSON.stringify(example ?? null, null, 2);
}
