"use client";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import { useState } from "react";
import { EntityFilters, WindowControl } from "./EntityFilters";
import type { EntityFilterState } from "./EntityParts";

type SystemRow = { name: string; kind: string; href: string; calls: number; errors: number };
const columns: Column<SystemRow>[] = [
  {
    id: "name",
    header: "System",
    cell: (r) => (
      <Link className="font-medium hover:underline" href={r.href}>
        {r.name}
      </Link>
    ),
  },
  { id: "kind", header: "Type", cell: (r) => r.kind },
  { id: "calls", header: "Runs or calls", cell: (r) => r.calls },
  { id: "errors", header: "Errors", cell: (r) => r.errors },
];
export function SystemsView({
  rows,
  filters,
}: {
  rows: SystemRow[] | null;
  filters: EntityFilterState;
}) {
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  return (
    <Page>
      <PageHeader title="All Systems" actions={<WindowControl filters={filters} />} />
      <PageBody wide>
        <EntityFilters
          filters={filters}
          search={search}
          onSearch={setSearch}
          placeholder="Filter systems…"
        />
        {rows ? (
          <DataTable
            caption="All Systems"
            columns={columns}
            rows={rows.filter((row) => `${row.name} ${row.kind}`.toLowerCase().includes(needle))}
            rowKey={(row) => row.href}
            empty={needle ? "No matching systems" : "No systems in this window"}
          />
        ) : (
          <Callout tone="danger" title="Could not load systems">
            Reload the page to try again.
          </Callout>
        )}
      </PageBody>
    </Page>
  );
}
