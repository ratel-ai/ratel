"use client";

import { useEffect, useState } from "react";
import type { SqlResult } from "@/lib/synthesis/metrics/query";
import type { RqlEntity } from "@/lib/synthesis/rql/domain/result-shape";
import { type ResultRow, recordsRequest } from "@/lib/views/dashboards/result-table";
import type { LoadRecords, Records, RecordsRequest } from "@/lib/views/traces/records";

/** `none`: no shown row has an id, so there is nothing to read. */
export type RecordsRead = Records | "loading" | "failed" | "none";

type Reads = ReadonlyMap<string, Records | "failed">;

/**
 * The records of the shown rows, by one read for the page. A page read once stays while the result
 * does, so a step back or a sort back reads nothing.
 */
export function useRecords(
  projectId: string,
  result: SqlResult,
  entity: RqlEntity,
  rows: readonly ResultRow[],
  load: LoadRecords,
): { records: RecordsRead; retry: () => void } {
  // The same ids are the same read, in whatever order the rows name them.
  const request = recordsRequest(entity, rows);
  const key = request && JSON.stringify(request);
  const [reads, setReads] = useState<{ of: SqlResult; pages: Reads }>({
    of: result,
    pages: new Map(),
  });
  // A new run can find the same ids with new numbers.
  const pages = reads.of === result ? reads.pages : undefined;
  if (!pages) setReads({ of: result, pages: new Map() });
  const found = key === null ? "none" : pages?.get(key);

  useEffect(() => {
    if (key === null || found !== undefined) return;
    const controller = new AbortController();
    load(projectId, JSON.parse(key) as RecordsRequest, controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) console.error("result records read failed", error);
        return "failed" as const;
      })
      .then((read) => {
        if (controller.signal.aborted) return;
        setReads((current) =>
          current.of === result
            ? { of: result, pages: new Map(current.pages).set(key, read) }
            : current,
        );
      });
    return () => controller.abort();
  }, [projectId, result, key, found, load]);

  return {
    records: found ?? "loading",
    retry: () =>
      setReads((current) => ({
        ...current,
        pages: new Map([...current.pages].filter(([asked]) => asked !== key)),
      })),
  };
}
