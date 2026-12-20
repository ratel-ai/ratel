"use client";

import { EmptyState } from "@ratel/design-system/states";
import { ListFilter } from "lucide-react";
import type { SqlResult } from "@/lib/synthesis/metrics/query";
import { RqlTable } from "../dashboards/RqlTable";

/**
 * The matching traces of the incident as the Traces list shows them, newest first, 100 at most.
 * Null `result`: the stored query is malformed, so no check says the rule.
 */
export function IncidentMatches({
  projectId,
  result,
}: {
  projectId: string;
  result: SqlResult | null;
}) {
  if (!result)
    return (
      <EmptyState
        icon={ListFilter}
        title="No check for this rule"
        description="The rule's stored query needs attention: no trace can be checked."
      />
    );
  if (result.rows.length === 0)
    return (
      <EmptyState
        icon={ListFilter}
        title="No matching trace"
        description="No trace of the incident's window fails the rule's check."
      />
    );
  return (
    <div className="h-96 overflow-hidden rounded-lg border border-line bg-raised shadow-card">
      <RqlTable
        projectId={projectId}
        result={result}
        label="Matching traces"
        fill
        records
        reason={null}
      />
    </div>
  );
}
