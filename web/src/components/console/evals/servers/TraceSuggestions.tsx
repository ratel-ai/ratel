"use client";

import { Button } from "@ratel/design-system/button";
import { Checkbox } from "@ratel/design-system/checkbox";
import { useState } from "react";
import type { McpTargetKind } from "@/lib/views/evals/domain/target";
import type { TraceCase } from "@/lib/views/mcp-evals/trace-cases";
import { evalsApi, send } from "../request";

/**
 * Cases that the production traces of the server suggest. Nothing is a row until the person chooses
 * it, and a chosen one can still change in the form.
 */
export function TraceSuggestions({
  projectId,
  serverId,
  kind,
  onAdd,
}: {
  projectId: string;
  serverId: string;
  kind: McpTargetKind;
  onAdd: (cases: TraceCase[]) => void;
}) {
  const [cases, setCases] = useState<TraceCase[] | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    const answer = await send<{ cases: TraceCase[] }>(
      "GET",
      `${evalsApi(projectId)}/servers/${serverId}/suggestions?kind=${kind}`,
    );
    setLoading(false);
    setProblem(answer.ok ? null : answer.message);
    if (answer.ok) setCases(answer.data.cases);
  }

  function toggle(index: number, on: boolean) {
    const next = new Set(chosen);
    if (on) next.add(index);
    else next.delete(index);
    setChosen(next);
  }

  if (cases === null) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" loading={loading} onClick={load}>
          Suggest from traces
        </Button>
        {problem ? (
          <p role="alert" className="min-w-0 flex-1 text-xs text-fg-muted">
            {problem}
          </p>
        ) : null}
      </div>
    );
  }
  if (cases.length === 0) {
    return (
      <p className="text-xs text-fg-subtle">
        The newest traces of this server in the last 90 days give no case.
      </p>
    );
  }
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-xs font-medium text-fg-muted">From production traces</legend>
      <ul className="flex max-h-60 flex-col overflow-y-auto rounded-md border border-line">
        {cases.map((one, index) => (
          <li
            key={`${one.turnId}-${one.name}-${JSON.stringify(one.input)}`}
            className="border-b border-line px-3 py-1.5 last:border-b-0"
          >
            <Checkbox
              className="w-full min-w-0"
              checked={chosen.has(index)}
              onCheckedChange={(on) => toggle(index, on)}
              label={
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-fg">
                    {typeof one.input === "string" ? one.input : JSON.stringify(one.input)}
                  </span>
                  {one.answer ? (
                    <span className="truncate text-xs text-fg-subtle">Then: {one.answer}</span>
                  ) : null}
                </span>
              }
            />
          </li>
        ))}
      </ul>
      <Button
        size="sm"
        className="self-start"
        disabled={chosen.size === 0}
        onClick={() => {
          onAdd(cases.filter((_, index) => chosen.has(index)));
          setChosen(new Set());
        }}
      >
        Add {chosen.size === 0 ? "chosen" : chosen.size} as rows
      </Button>
    </fieldset>
  );
}
