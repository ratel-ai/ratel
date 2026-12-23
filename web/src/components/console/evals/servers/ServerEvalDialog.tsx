"use client";

import { Button, IconButton } from "@ratel/design-system/button";
import { Dialog, DialogClose, DialogContent } from "@ratel/design-system/dialog";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { Callout } from "@ratel/design-system/states";
import { Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  checkScorers,
  checkTrials,
  type Errors,
  type ScorerPick,
} from "@/lib/views/evals/eval-form";
import type { LibraryEntry } from "@/lib/views/evals/scorer-library";
import { type CallDraft, callRowsOf } from "@/lib/views/mcp-evals/forms";
import type { ServerEvalView } from "@/lib/views/mcp-evals/service";
import { evalsApi, send } from "../request";
import { ScorerPicker } from "../ScorerPicker";

/** A new eval starts with the check that the tool gives no error. */
const FIRST_SCORER: ScorerPick = {
  key: "predefined:output_field_equals",
  gating: true,
  settings: { field: "isError", value: "false" },
};

/** "New eval" of an MCP server: direct calls, each with a tool and its arguments, and the scorers. */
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
  const [scorers, setScorers] = useState<ScorerPick[]>([FIRST_SCORER]);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [calls, setCalls] = useState([{ id: 0, ...emptyCall(server) }]);

  function save() {
    const found: Errors = {};
    if (name.trim() === "") found.name = "Give the eval a name.";
    const picked = checkScorers(scorers, library, found);
    const count = checkTrials(trials, found);
    const rows = callRowsOf(calls);
    setErrors(found);
    setProblem(rows.ok ? null : rows.error);
    if (Object.keys(found).length > 0 || !rows.ok) return;
    startTransition(async () => {
      const answer = await send<{ href: string }>(
        "POST",
        `${evalsApi(projectId)}/servers/${server.serverId}/evals`,
        { kind: "mcp_call", name, trials: count, rows: rows.value, scorers: picked },
      );
      if (!answer.ok) {
        setProblem(answer.message);
        return;
      }
      startTransition(() => router.push(answer.data.href));
    });
  }

  const setCall = (id: number, fields: Partial<CallDraft>) =>
    setCalls(calls.map((call) => (call.id === id ? { ...call, ...fields } : call)));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`New eval of ${server.name}`}
        description="Each row calls one tool with fixed arguments. No agent and no model run."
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
                  onClick={() => setCalls(calls.filter(({ id }) => id !== call.id))}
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
            onClick={() =>
              setCalls([
                ...calls,
                { id: Math.max(...calls.map(({ id }) => id)) + 1, ...emptyCall(server) },
              ])
            }
          >
            <Plus aria-hidden /> Add call
          </Button>
        </fieldset>
        <div className="flex flex-col gap-2 border-t border-line pt-3">
          <p className="text-xs text-fg-subtle">
            The output of a call has the fields isError, text, structured and error. A field of a
            structured result is structured.&lt;name&gt;.
          </p>
          <ScorerPicker
            projectId={projectId}
            library={library}
            picks={scorers}
            onChange={setScorers}
            errors={errors}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function emptyCall(server: ServerEvalView): CallDraft {
  return { name: "", tool: server.tools[0]?.name ?? "", args: "{}" };
}
