"use client";

import { Badge, type Tone } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Select } from "@ratel/design-system/select";
import { TabNav } from "@ratel/design-system/tabs";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import {
  changeAgentRoutineAction,
  createAgentRoutineAction,
  disableAgentRoutineAction,
  enableAgentRoutineAction,
  listAgentRoutineRunsAction,
  runAgentRoutineAction,
} from "@/app/(console)/project/[projectId]/agent/routine-actions";
import { agentHref } from "@/lib/agents/paths";
import type { RoutineDto, RoutineRunDto } from "@/lib/agents/routines/dto";
import { formatConditions, parseConditions } from "@/lib/agents/routines/triggers";

const RUN_TONE: Record<RoutineRunDto["status"], Tone> = {
  queued: "neutral",
  running: "info",
  succeeded: "success",
  failed: "danger",
  stopped: "warning",
};

const ORIGIN_LABEL: Record<RoutineDto["origin"], string> = {
  system: "System",
  agent: "Agent",
  user: "Member",
};

const KIND_OPTIONS = [
  { value: "periodic", label: "On a schedule" },
  { value: "triggered", label: "On events" },
  { value: "manual", label: "Only when run" },
];

const SOURCE_OPTIONS = [
  { value: "alerts", label: "Alerts" },
  { value: "scorers", label: "Scorers" },
  { value: "traces", label: "Traces" },
];

const WINDOW_OPTIONS = [
  { value: "1", label: "1 minute" },
  { value: "5", label: "5 minutes" },
  { value: "15", label: "15 minutes" },
  { value: "60", label: "1 hour" },
  { value: "1440", label: "1 day" },
];

/** A trigger as the form edits it: the conditions on one line. */
type DraftTrigger = {
  source: string;
  type: string;
  windowMinutes: string;
  dedupeField: string;
  conditions: string;
};

const NEW_TRIGGER: DraftTrigger = {
  source: "alerts",
  type: "alert.fired",
  windowMinutes: "5",
  dedupeField: "",
  conditions: "",
};

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 4,
});

type Draft = {
  name: string;
  description: string;
  instructions: string;
  kind: "periodic" | "triggered" | "manual";
  schedule: string;
  timeZone: string;
  triggers: DraftTrigger[];
  budgetUsd: string;
};

/**
 * The Agent tab's Routines section (spec 6, 9.2): the project's routines and the member's own.
 * A member creates one, changes it, pauses or enables it, runs it now, and reads its run history
 * (status, cost, cards, thread and trace of each run). The same actions are MCP operations.
 */
export function AgentRoutinesView({
  projectId,
  projectName,
  sections,
  routines: initialRoutines,
  runs: initialRuns,
}: {
  projectId: string;
  projectName: string;
  sections: readonly { id: string; label: string; href: string; exact: boolean }[];
  routines: RoutineDto[];
  /** The latest runs of each routine, by routine id. */
  runs: Record<string, RoutineRunDto[]>;
}) {
  const [routines, setRoutines] = useState(initialRoutines);
  const [runs, setRuns] = useState(initialRuns);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const replace = (routine: RoutineDto) =>
    setRoutines((current) =>
      current.some((r) => r.id === routine.id)
        ? current.map((r) => (r.id === routine.id ? routine : r))
        : [routine, ...current],
    );

  const refreshRuns = async (routineId: string) => {
    const read = await listAgentRoutineRunsAction({ projectId, routineId });
    if (read.ok) setRuns((current) => ({ ...current, [routineId]: read.runs }));
  };

  const act = async (routine: RoutineDto, action: "run" | "pause" | "enable"): Promise<void> => {
    setError(null);
    if (action === "run") {
      const ran = await runAgentRoutineAction({ projectId, routineId: routine.id });
      if (!ran.ok) return setError(ran.error);
      await refreshRuns(routine.id);
      return;
    }
    const set =
      action === "pause"
        ? await disableAgentRoutineAction({ projectId, routineId: routine.id })
        : await enableAgentRoutineAction({ projectId, routineId: routine.id });
    if (!set.ok) return setError(set.error);
    replace(set.routine);
  };

  const save = async (routine: RoutineDto | null, draft: Draft): Promise<string | null> => {
    const triggers = [];
    for (const trigger of draft.kind === "triggered" ? draft.triggers : []) {
      const parsed = parseConditions(trigger.conditions);
      if (!parsed.ok) return parsed.error;
      triggers.push({
        source: trigger.source,
        type: trigger.type,
        windowMinutes: Number(trigger.windowMinutes),
        filter: parsed.conditions,
        ...(trigger.dedupeField ? { dedupeField: trigger.dedupeField } : {}),
      });
    }
    const fields = {
      triggers,
      name: draft.name,
      description: draft.description,
      instructions: draft.instructions,
      kind: draft.kind,
      schedule: draft.kind === "periodic" ? draft.schedule : null,
      timeZone: draft.timeZone,
      ...(draft.budgetUsd ? { budgetUsd: Number(draft.budgetUsd) } : {}),
    };
    const saved = routine
      ? await changeAgentRoutineAction({ projectId, routineId: routine.id, ...fields })
      : await createAgentRoutineAction({ projectId, ...fields });
    if (!saved.ok) return saved.error;
    replace(saved.routine);
    setEditing(null);
    return null;
  };

  return (
    <Page>
      <PageHeader
        title="Agent"
        description={`The ${projectName} project's agent runs these routines on their own and puts what it finds in Needs you.`}
        tabs={<TabNav label="Agent sections" tabs={sections} />}
        actions={
          <Button onClick={() => setEditing("new")} disabled={editing === "new"}>
            New routine
          </Button>
        }
      />
      <PageBody>
        <div className="flex flex-col gap-4">
          {error ? (
            <p role="alert" className="text-ui text-danger">
              {error}
            </p>
          ) : null}
          {editing === "new" ? (
            <RoutineForm routine={null} onSave={save} onCancel={() => setEditing(null)} />
          ) : null}
          {routines.length === 0 && editing !== "new" ? (
            <p className="text-ui text-fg-muted">
              No routine yet. Make one here, or ask the agent in the chat: “check every Monday that
              the error rate is under 2%”.
            </p>
          ) : null}
          <ul className="flex flex-col gap-4" aria-label="Routines">
            {routines.map((routine) =>
              editing === routine.id ? (
                <li key={routine.id}>
                  <RoutineForm routine={routine} onSave={save} onCancel={() => setEditing(null)} />
                </li>
              ) : (
                <RoutineRow
                  key={routine.id}
                  projectId={projectId}
                  routine={routine}
                  runs={runs[routine.id] ?? []}
                  onAct={(action) => void act(routine, action)}
                  onEdit={() => setEditing(routine.id)}
                  onRefresh={() => void refreshRuns(routine.id)}
                />
              ),
            )}
          </ul>
        </div>
      </PageBody>
    </Page>
  );
}

function RoutineRow({
  projectId,
  routine,
  runs,
  onAct,
  onEdit,
  onRefresh,
}: {
  projectId: string;
  routine: RoutineDto;
  runs: RoutineRunDto[];
  onAct(action: "run" | "pause" | "enable"): void;
  onEdit(): void;
  onRefresh(): void;
}) {
  return (
    <li className="flex flex-col gap-3 rounded-lg border border-line bg-raised p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-fg">{routine.name}</h2>
            <Badge tone={routine.enabled ? "success" : "neutral"}>
              {routine.enabled ? "On" : "Paused"}
            </Badge>
            <Badge tone="neutral">{ORIGIN_LABEL[routine.origin]}</Badge>
            {routine.scope === "user" ? <Badge tone="accent">Only you</Badge> : null}
          </div>
          {routine.description ? (
            <p className="text-ui text-fg-muted">{routine.description}</p>
          ) : null}
          <p className="text-xs text-fg-subtle">
            {routine.kind === "periodic"
              ? `Schedule ${routine.schedule} (${routine.timeZone})`
              : routine.kind === "triggered"
                ? `On ${routine.triggers.map((t) => `${t.type} (${t.windowMinutes} min window)`).join(", ")}`
                : "Runs only when someone runs it"}
            {routine.nextRunAt ? ` · next ${new Date(routine.nextRunAt).toLocaleString()}` : ""}
            {` · up to ${usd.format(routine.budgetUsd)} a run`}
            {routine.ownerName ? ` · by ${routine.ownerName}` : ""}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => onAct("run")}>
            Run now
          </Button>
          <Button variant="secondary" onClick={() => onAct(routine.enabled ? "pause" : "enable")}>
            {routine.enabled ? "Pause" : "Enable"}
          </Button>
          <Button variant="ghost" onClick={onEdit}>
            Edit
          </Button>
        </div>
      </div>
      <details>
        <summary className="cursor-pointer text-ui text-fg-muted">Instructions</summary>
        <p className="mt-2 whitespace-pre-wrap text-ui text-fg">{routine.instructions}</p>
      </details>
      <section aria-label={`Runs of ${routine.name}`} className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h3 className="text-ui font-medium text-fg">Runs</h3>
          <Button variant="ghost" size="sm" onClick={onRefresh}>
            Refresh
          </Button>
        </div>
        {runs.length === 0 ? (
          <p className="text-xs text-fg-subtle">No run yet.</p>
        ) : (
          <table className="w-full text-left text-ui">
            <thead className="text-xs text-fg-subtle">
              <tr>
                <th className="py-1 font-normal">Started</th>
                <th className="py-1 font-normal">By</th>
                <th className="py-1 font-normal">Status</th>
                <th className="py-1 text-right font-normal">Cost</th>
                <th className="py-1 text-right font-normal">Cards</th>
                <th className="py-1 pl-6 font-normal">Thread</th>
                <th className="py-1 font-normal">Trace</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id} className="border-t border-line">
                  <td className="py-1.5">
                    {new Date(run.startedAt ?? run.createdAt).toLocaleString()}
                  </td>
                  <td className="py-1.5 text-fg-muted">
                    {run.trigger === "schedule"
                      ? "Schedule"
                      : run.trigger === "manual"
                        ? "A member"
                        : `${run.eventCount} events`}
                  </td>
                  <td className="py-1.5">
                    <Badge tone={RUN_TONE[run.status]}>{run.status}</Badge>
                    {run.error ? (
                      <span className="ml-2 text-xs text-fg-subtle">{run.error}</span>
                    ) : null}
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{usd.format(run.costUsd)}</td>
                  <td className="py-1.5 text-right tabular-nums">{run.cards}</td>
                  <td className="py-1.5 pl-6">
                    {run.threadId ? (
                      <Link
                        className="text-accent hover:underline"
                        href={agentHref(projectId, run.threadId)}
                      >
                        Open
                      </Link>
                    ) : null}
                  </td>
                  <td className="py-1.5">
                    {run.traceHref && run.traceId ? (
                      <Link
                        className="font-mono text-xs text-accent hover:underline"
                        href={run.traceHref}
                        title="Open the run's trace in Ratel's own project"
                      >
                        {run.traceId.slice(0, 12)}
                      </Link>
                    ) : run.traceId ? (
                      <code
                        className="text-xs text-fg-muted"
                        title="The run's trace in Ratel's own project"
                      >
                        {run.traceId.slice(0, 12)}
                      </code>
                    ) : (
                      <span className="text-xs text-fg-subtle">none</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </li>
  );
}

function RoutineForm({
  routine,
  onSave,
  onCancel,
}: {
  routine: RoutineDto | null;
  onSave(routine: RoutineDto | null, draft: Draft): Promise<string | null>;
  onCancel(): void;
}) {
  const [draft, setDraft] = useState<Draft>({
    name: routine?.name ?? "",
    description: routine?.description ?? "",
    instructions: routine?.instructions ?? "",
    kind: routine?.kind ?? "periodic",
    schedule: routine?.schedule ?? "0 9 * * 1",
    timeZone: routine?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC",
    triggers: routine?.triggers.length
      ? routine.triggers.map((trigger) => ({
          source: trigger.source,
          type: trigger.type,
          windowMinutes: String(trigger.windowMinutes),
          dedupeField: trigger.dedupeField ?? "",
          conditions: formatConditions(trigger.filter),
        }))
      : [NEW_TRIGGER],
    budgetUsd: routine ? String(routine.budgetUsd) : "",
  });
  const setTrigger = (index: number, key: keyof DraftTrigger, value: string) =>
    setDraft((current) => ({
      ...current,
      triggers: current.triggers.map((trigger, i) =>
        i === index ? { ...trigger, [key]: value } : trigger,
      ),
    }));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (key: keyof Draft) => (value: string) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(await onSave(routine, draft));
    setSaving(false);
  };

  return (
    <form
      onSubmit={submit}
      aria-label={routine ? `Edit ${routine.name}` : "New routine"}
      className="flex flex-col gap-3 rounded-lg border border-line-strong p-4"
    >
      <Field label="Name">
        {(control) => (
          <Input
            {...control}
            value={draft.name}
            onChange={(e) => set("name")(e.target.value)}
            required
          />
        )}
      </Field>
      <Field label="Description" description="What it is for, in one line.">
        {(control) => (
          <Input
            {...control}
            value={draft.description}
            onChange={(e) => set("description")(e.target.value)}
          />
        )}
      </Field>
      <Field label="Instructions" description="What the agent does on each run.">
        {(control) => (
          <Textarea
            {...control}
            rows={4}
            value={draft.instructions}
            onChange={(e) => set("instructions")(e.target.value)}
            required
          />
        )}
      </Field>
      <div className="flex flex-wrap gap-3">
        <Field label="Runs">
          {(control) => (
            <Select
              {...control}
              aria-label="Runs"
              options={KIND_OPTIONS}
              value={draft.kind}
              onValueChange={(value) => set("kind")(value)}
            />
          )}
        </Field>
        {draft.kind === "periodic" ? (
          <>
            <Field label="Schedule" description="A cron: 0 9 * * 1 is Mondays at 09:00.">
              {(control) => (
                <Input
                  {...control}
                  value={draft.schedule}
                  onChange={(e) => set("schedule")(e.target.value)}
                />
              )}
            </Field>
            <Field label="Time zone">
              {(control) => (
                <Input
                  {...control}
                  value={draft.timeZone}
                  onChange={(e) => set("timeZone")(e.target.value)}
                />
              )}
            </Field>
          </>
        ) : null}
        <Field label="Budget a run (USD)" description="Empty: the default.">
          {(control) => (
            <Input
              {...control}
              type="number"
              step="0.01"
              min="0.01"
              value={draft.budgetUsd}
              onChange={(e) => set("budgetUsd")(e.target.value)}
            />
          )}
        </Field>
      </div>
      {draft.kind === "triggered" ? (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-xs font-medium text-fg-muted">
            Triggers: one run per window with all the matching events
          </legend>
          {draft.triggers.map((trigger, index) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: the triggers have no id; the order is the identity
              key={index}
              className="flex flex-wrap items-end gap-3 rounded-md border border-line p-3"
            >
              <Field label="Source">
                {(control) => (
                  <Select
                    {...control}
                    aria-label="Source"
                    options={SOURCE_OPTIONS}
                    value={trigger.source}
                    onValueChange={(value) => setTrigger(index, "source", value)}
                  />
                )}
              </Field>
              <Field label="Event type" description="As alert.fired, or alert.* for all.">
                {(control) => (
                  <Input
                    {...control}
                    value={trigger.type}
                    onChange={(e) => setTrigger(index, "type", e.target.value)}
                  />
                )}
              </Field>
              <Field label="Window">
                {(control) => (
                  <Select
                    {...control}
                    aria-label="Window"
                    options={WINDOW_OPTIONS}
                    value={trigger.windowMinutes}
                    onValueChange={(value) => setTrigger(index, "windowMinutes", value)}
                  />
                )}
              </Field>
              <Field label="Filter" description="As payload.errorRate gte 0.05; severity gte high">
                {(control) => (
                  <Input
                    {...control}
                    value={trigger.conditions}
                    onChange={(e) => setTrigger(index, "conditions", e.target.value)}
                  />
                )}
              </Field>
              <Field label="Dedupe field" description="As subjects.id: counted once a run.">
                {(control) => (
                  <Input
                    {...control}
                    value={trigger.dedupeField}
                    onChange={(e) => setTrigger(index, "dedupeField", e.target.value)}
                  />
                )}
              </Field>
              {draft.triggers.length > 1 ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      triggers: current.triggers.filter((_, i) => i !== index),
                    }))
                  }
                >
                  Remove
                </Button>
              ) : null}
            </div>
          ))}
          <div>
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  triggers: [...current.triggers, NEW_TRIGGER],
                }))
              }
            >
              Add a trigger
            </Button>
          </div>
        </fieldset>
      ) : null}
      {error ? (
        <p role="alert" className="text-ui text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={saving}>
          {routine ? "Save" : "Create"}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
