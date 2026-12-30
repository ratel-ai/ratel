import { formatTimestamp } from "@/lib/synthesis/traces/v2/format";

/** "Started 12 Oct 2026, 09:14 in checkout": the line under a trace's title. */
export function traceDescription(startedAt: string, service: string | null): string {
  return `Started ${formatTimestamp(startedAt)}${service ? ` in ${service}` : ""}`;
}
