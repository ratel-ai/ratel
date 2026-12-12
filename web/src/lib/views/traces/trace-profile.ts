import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";
import type { ReadProfile } from "@/lib/readings/trace-signals/project-profile";

/** The profile a Traces page reads its project by (RTL-410): null on any failure. Server only. */
export function traceProfileFor(projectId: string): Promise<ReadProfile | null> {
  return projectProfileFor(projectId);
}
