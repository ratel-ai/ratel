"use client";

import { Button, IconButton } from "@ratel/design-system/button";
import { Dialog, DialogClose, DialogContent } from "@ratel/design-system/dialog";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { Callout } from "@ratel/design-system/states";
import { Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { McpTargetKind } from "@/lib/views/evals/domain/target";
import {
  checkScorers,
  checkTrials,
  type Errors,
  expectedAnswerNote,
  type ScorerPick,
} from "@/lib/views/evals/eval-form";
import type { LibraryEntry } from "@/lib/views/evals/scorer-library";
import {
  type CallDraft,
  callDraftOf,
  callRowsOf,
  type TaskDraft,
  taskDraftOf,
  taskRowsOf,
} from "@/lib/views/mcp-evals/forms";
import type { ServerEvalView } from "@/lib/views/mcp-evals/service";
import { Choice } from "../Choice";
import { evalsApi, send } from "../request";
import { ScorerPicker } from "../ScorerPicker";
import { TraceSuggestions } from "./TraceSuggestions";

type Kind = McpTargetKind;

/** What a new eval checks first: the agent used a tool, or the tool gave no error. */
function firstScorers(kind: Kind, server: ServerEvalView): ScorerPick[] {
  const pick = (key: string, settings: Record<string, string>) => [
    { key: `predefined:${key}`, gating: true, settings },
  ];
  return kind === "mcp_task"
    ? pick("expected_tool", { tool: server.tools[0]?.name ?? "" })
    : pick("output_field_equals", { field: "isError", value: "false" });
}

/**
 * "New eval" of an MCP server: tasks for the reference agent, or direct calls of one tool with its
 * arguments. Then the scorers of the library.
 */
export function ServerEvalDialog({
  projectId,
  server,
  library,
  open,
  onOpenChange,
}: {
  projectId: string;
  server: ServerEvalView;
  library: readonly LibraryEntry[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState("");
  const [trials, setTrials] = useState("1");
  const [kind, setKind] = useState<Kind>("mcp_task");
  const [scorers, setScorers] = useState<ScorerPick[]>(() => firstScorers("mcp_task", server));
  const [tasks, setTasks] = useState([{ id: 0, ...EMPTY_TASK }]);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [calls, setCalls] = useState([{ id: 0, ...emptyCall(server) }]);

  // A direct call has no field for an expected answer. A task can leave it empty.
  const unanswered =
    kind === "mcp_call"
      ? "Direct calls"
      : tasks.some(({ expected }) => expected.trim() === "")
        ? "Some tasks"
        : null;
  const note = unanswered ? expectedAnswerNote(scorers, library, unanswered) : null;

  function save() {
    const found: Errors = {};
    if (name.trim() === "") found.name = "Give the eval a name.";
    const picked = checkScorers(scorers, library, found);
    const count = checkTrials(trials, found);
    const rows = kind === "mcp_task" ? taskRowsOf(tasks) : callRowsOf(calls);
    setErrors(found);
    setProblem(rows.ok ? null : rows.error);
    if (Object.keys(found).length > 0 || !rows.ok) return;
    startTransition(async () => {
      const answer = await send<{ href: string }>(
        "POST",
        `${evalsApi(projectId)}/servers/${server.serverId}/evals`,
        { kind, name, trials: count, rows: rows.value, scorers: picked },
      );
      if (!answer.ok) {
        setProblem(answer.message);
        return;
      }
      startTransition(() => router.push(answer.data.href));
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`New eval of ${server.name}`}
        description="Each row runs in a new container of the server."
        className="w-[min(40rem,calc(100vw-2rem))]"
        footer={
          <>
            <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
            <Button variant="primary" onClick={save} loading={pending}>
              Create eval
            </Button>
          </>
        }
      >
        {problem ? (
          <Callout tone="danger" title="Not created">
            {problem}
          </Callout>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
          <Field label="Name" error={errors.name}>
            {(control) => (
              <Input
                {...control}
                value={name}
                maxLength={100}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <Field label="Trials of each row" error={errors.trials}>
            {(control) => (
              <Input
                {...control}
                type="number"
                min={1}
                max={20}
                value={trials}
                onChange={(event) => setTrials(event.target.value)}
              />
            )}
          </Field>
        </div>
        <Choice
          legend="What a row does"
          name="server-eval-kind"
          value={kind}
          onChange={(next) => {
            setKind(next);
            setScorers(firstScorers(next, server));
          }}
          options={[
            {
              value: "mcp_task",
              label: "Agent task",
              description:
                server.agentProblem ??
                "A reference agent gets a request and works with the tools of the server.",
            },
            {
              value: "mcp_call",
              label: "Direct call",
              description: "One tool with fixed arguments. No agent and no model.",
            },
          ]}
        />
        <TraceSuggestions
          key={kind}
          projectId={projectId}
          serverId={server.serverId}
          kind={kind}
          onAdd={(chosen) => {
            if (kind === "mcp_task") {
              const kept = tasks.filter((task) => !isUntouched(task, EMPTY_TASK));
              setTasks(numbered([...kept, ...chosen.map(taskDraftOf)]));
            } else {
              const kept = calls.filter((call) => !isUntouched(call, emptyCall(server)));
              setCalls(numbered([...kept, ...chosen.map(callDraftOf)]));
            }
          }}
        />
        {kind === "mcp_task" ? (
          <TaskRows tasks={tasks} onChange={setTasks} />
        ) : (
          <CallRows server={server} calls={calls} onChange={setCalls} />
        )}
        <div className="flex flex-col gap-2 border-t border-line pt-3">
          <p className="text-xs text-fg-subtle">
            {kind === "mcp_task"
              ? "The scorers read the answer of the agent and its tool calls. A judge compares the answer with the expected one."
              : "The output of a call has the fields isError, text, structured and error. A field of a structured result is structured.<name>."}
          </p>
          <ScorerPicker
            projectId={projectId}
            library={library}
            picks={scorers}
            onChange={setScorers}
            errors={errors}
          />
          {note ? <p className="text-xs text-warning">{note}</p> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

type TaskRow = TaskDraft & { id: number };
type CallRow = CallDraft & { id: number };

function TaskRows({ tasks, onChange }: { tasks: TaskRow[]; onChange: (tasks: TaskRow[]) => void }) {
  const set = (id: number, fields: Partial<TaskDraft>) =>
    onChange(tasks.map((task) => (task.id === id ? { ...task, ...fields } : task)));
  return (
    <fieldset className="flex flex-col gap-2 border-t border-line pt-3">
      <legend className="sr-only">Tasks</legend>
      <h3 className="text-sm font-semibold text-fg">Tasks</h3>
      {tasks.map((task, index) => (
        <div key={task.id} className="flex flex-col gap-2 rounded-md border border-line p-3">
          <div className="grid items-end gap-2 sm:grid-cols-[1fr_auto]">
            <Field label="Row name">
              {(control) => (
                <Input
                  {...control}
                  value={task.name}
                  maxLength={200}
                  placeholder={`Task ${index + 1}`}
                  onChange={(event) => set(task.id, { name: event.target.value })}
                />
              )}
            </Field>
            <IconButton
              label="Remove the task"
              icon={<X aria-hidden />}
              disabled={tasks.length === 1}
              onClick={() => onChange(tasks.filter(({ id }) => id !== task.id))}
            />
          </div>
          <Field label="Request">
            {(control) => (
              <Textarea
                {...control}
                rows={2}
                value={task.request}
                placeholder="Is order A200 late?"
                onChange={(event) => set(task.id, { request: event.target.value })}
              />
            )}
          </Field>
          <Field label="Expected answer (optional)">
            {(control) => (
              <Input
                {...control}
                value={task.expected}
                onChange={(event) => set(task.id, { expected: event.target.value })}
              />
            )}
          </Field>
        </div>
      ))}
      <Button
        size="sm"
        className="self-start"
        onClick={() => onChange([...tasks, { id: nextId(tasks), ...EMPTY_TASK }])}
      >
        <Plus aria-hidden /> Add task
      </Button>
    </fieldset>
  );
}

function CallRows({
  server,
  calls,
  onChange,
}: {
  server: ServerEvalView;
  calls: CallRow[];
  onChange: (calls: CallRow[]) => void;
}) {
  const setCall = (id: number, fields: Partial<CallDraft>) =>
    onChange(calls.map((call) => (call.id === id ? { ...call, ...fields } : call)));
  return (
    <fieldset className="flex flex-col gap-2 border-t border-line pt-3">
      <legend className="sr-only">Calls</legend>
      <h3 className="text-sm font-semibold text-fg">Calls</h3>
      {calls.map((call, index) => (
        <div key={call.id} className="flex flex-col gap-2 rounded-md border border-line p-3">
          <div className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Field label="Row name">
              {(control) => (
                <Input
                  {...control}
                  value={call.name}
                  maxLength={200}
                  placeholder={`Call ${index + 1}`}
                  onChange={(event) => setCall(call.id, { name: event.target.value })}
                />
              )}
            </Field>
            <Field label="Tool">
              {(control) => (
                <Select
                  id={control.id}
                  aria-label="Tool"
                  value={call.tool}
                  placeholder="Choose a tool"
                  onValueChange={(tool) => setCall(call.id, { tool })}
                  options={server.tools.map((tool) => ({ value: tool.name, label: tool.name }))}
                />
              )}
            </Field>
            <IconButton
              label="Remove the call"
              icon={<X aria-hidden />}
              disabled={calls.length === 1}
              onClick={() => onChange(calls.filter(({ id }) => id !== call.id))}
            />
          </div>
          <Field label="Arguments (JSON)">
            {(control) => (
              <Textarea
                {...control}
                rows={2}
                className="font-mono"
                value={call.args}
                onChange={(event) => setCall(call.id, { args: event.target.value })}
              />
            )}
          </Field>
        </div>
      ))}
      <Button
        size="sm"
        className="self-start"
        onClick={() => onChange([...calls, { id: nextId(calls), ...emptyCall(server) }])}
      >
        <Plus aria-hidden /> Add call
      </Button>
    </fieldset>
  );
}

const EMPTY_TASK: TaskDraft = { name: "", request: "", expected: "" };

/** A row as the form made it. */
function isUntouched<T extends object>(row: T & { id: number }, empty: T): boolean {
  const { id: _, ...fields } = row;
  return JSON.stringify(fields) === JSON.stringify(empty);
}

function numbered<T extends object>(rows: readonly T[]): Array<T & { id: number }> {
  return rows.map((row, id) => ({ ...row, id }));
}

function nextId(rows: ReadonlyArray<{ id: number }>): number {
  return Math.max(...rows.map(({ id }) => id)) + 1;
}

function emptyCall(server: ServerEvalView): CallDraft {
  return { name: "", tool: server.tools[0]?.name ?? "", args: "{}" };
}
