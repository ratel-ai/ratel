import type { Registration } from "@/lib/contracts/registry";
import { fixRequestsEnabled } from "@/lib/views/fix-requests/gate";
import { RECONCILE_FIX_REQUESTS_JOB } from "@/lib/views/fix-requests/queue";
import { reconcileFixRequests } from "./reconcile";
import { liveReconcileDeps } from "./wiring";

/**
 * The fix requests' registration (RTL-2302): the `reconcile_fix_requests` job, queued by
 * `views/fix-requests/queue.ts` after a draft, an eval, a shipment, an archive or a restore. The
 * switch is read again when the job runs: a job queued before it went off does nothing.
 */
export const fixRequestsRegistration: Registration = {
  jobs: {
    [RECONCILE_FIX_REQUESTS_JOB]: async (job) => {
      if (!(await fixRequestsEnabled({ projectId: job.projectId }))) return { status: "off" };
      return reconcileFixRequests(job.projectId, liveReconcileDeps());
    },
  },
};
