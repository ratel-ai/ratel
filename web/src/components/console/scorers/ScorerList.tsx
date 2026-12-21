"use client";
import { Button } from "@ratel/design-system/button";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { scorerHref } from "@/lib/views/scorers/paths";
import type { PickerScorer } from "@/lib/views/scorers/picker";
import { ScorerPanel } from "./ScorerPanel";
import { useScorerPicker } from "./ScorerPickerProvider";

/**
 * Whether the New scorer Panel is open. The page holds it around its header and its body: New
 * scorer is in the header, the Panel in the list, inside the page's `ScorerPickerProvider`.
 */
type NewScorerState = { open: boolean; setOpen: (open: boolean) => void };

const NewScorerContext = createContext<NewScorerState | null>(null);

export function NewScorerProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const value = useMemo(() => ({ open, setOpen }), [open]);
  return <NewScorerContext value={value}>{children}</NewScorerContext>;
}

/** New scorer, in the page's header: off without the list, or at the project's limit. */
export function NewScorerButton({ disabled }: { disabled: boolean }) {
  const state = useContext(NewScorerContext);
  return (
    <Button variant="primary" disabled={disabled} onClick={() => state?.setOpen(true)}>
      New scorer
    </Button>
  );
}

/** The project's scorers, under the page's header, and the New scorer Panel. */
export function ScorerList() {
  const picker = useScorerPicker();
  const shared = useContext(NewScorerContext);
  const [own, setOwn] = useState(false);
  const { open, setOpen } = shared ?? { open: own, setOpen: setOwn };
  if (!picker) return null;
  const { projectId, data } = picker;
  const columns: Column<PickerScorer>[] = [
    {
      id: "name",
      header: "Scorer",
      cell: (r) => (
        <Link className="block hover:underline" href={scorerHref(projectId, r.id)}>
          <span className="font-medium">{r.name}</span>
          <span className="block text-xs text-fg-muted">{r.summary}</span>
        </Link>
      ),
    },
    { id: "state", header: "Status", cell: (r) => (r.enabled ? "Enabled" : "Disabled") },
    { id: "widgets", header: "Dashboard widgets", align: "right", cell: (r) => r.usage.widgets },
    { id: "alerts", header: "Alerts", align: "right", cell: (r) => r.usage.alerts },
    { id: "tasks", header: "Tasks", align: "right", cell: (r) => r.usage.tasks },
  ];
  return (
    <>
      {data.count >= data.limit ? <p>Project limit reached ({data.limit} scorers).</p> : null}
      {data.unread ? (
        <Callout tone="danger" title="Could not load scorers">
          Reload the page to try again.
        </Callout>
      ) : (
        <DataTable
          className="overflow-x-auto"
          caption="Scorers"
          columns={columns}
          rows={data.scorers}
          rowKey={(row) => row.id}
          empty="No scorers yet"
        />
      )}
      <ScorerPanel target={open ? { scorerId: null } : null} onClose={() => setOpen(false)} />
    </>
  );
}
