import type { Registration } from "@/lib/contracts/registry";
import { RECONCILE_FIX_REQUESTS_JOB } from "@/lib/views/fix-requests/queue";
import { reconcileFixRequests } from "./reconcile";
import { liveReconcileDeps } from "./wiring";

/**
 * The fix requests' registration (RTL-2302): the `reconcile_fix_requests` job, queued by
 * `views/fix-requests/queue.ts` after a draft, an eval, a shipment, an archive or a restore.
 */
export const fixRequestsRegistration: Registration = {
  jobs: {
    [RECONCILE_FIX_REQUESTS_JOB]: (job) => reconcileFixRequests(job.projectId, liveReconcileDeps()),
  },
};
