"use client";
import { Button } from "@ratel/design-system/button";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import { useState } from "react";
import { scorerHref } from "@/lib/views/scorers/paths";
import type { PickerScorer } from "@/lib/views/scorers/picker";
import { ScorerPanel, type ScorerPanelTarget } from "./ScorerPanel";
import { useScorerPicker } from "./ScorerPickerProvider";
export function ScorerList() {
  const picker = useScorerPicker();
  const [target, setTarget] = useState<ScorerPanelTarget | null>(null);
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
    <Page>
      <PageHeader
        title="Scorers"
        actions={
          <Button
            variant="primary"
            disabled={data.unread || data.count >= data.limit}
            onClick={() => setTarget({ scorerId: null })}
          >
            New scorer
          </Button>
        }
      />
      <PageBody wide>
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
      </PageBody>
      <ScorerPanel target={target} onClose={() => setTarget(null)} />
    </Page>
  );
}
