import type { DrainStep, Registration } from "@/lib/contracts/registry";
import { pruneIncidents } from "@/lib/views/incidents/store";

/**
 * One bounded batch of the incidents resolved more than 90 days ago each tick, whatever
 * `DATA_RETENTION_ENABLED` says, as the alert history: an incident is the alerts' own record.
 */
export function incidentsPruneStep(
  prune: () => Promise<number> = () => pruneIncidents(),
): DrainStep {
  return {
    name: "alert_incidents_prune",
    phase: "after",
    run: async () => ({ alertIncidentsPruned: await prune() }),
  };
}

export const incidentsRegistration: Registration = {
  drainSteps: [incidentsPruneStep()],
};
