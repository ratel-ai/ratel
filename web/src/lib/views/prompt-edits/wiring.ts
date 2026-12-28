import { getConfig } from "@/config";
import { getDb } from "@/lib/platform/db/client";
import { deploymentEnvironment } from "@/lib/platform/environment";
import type { ProviderChoice } from "@/lib/platform/provider-routing";
import { DAILY_ORG_BUDGET_USD } from "@/lib/views/eval-gate/models";
import { queueFixRequestsReconcile } from "@/lib/views/fix-requests/queue";
import { createFixShipment } from "@/lib/views/fixes/loop-queries";
import { configuredGitHubApp } from "@/lib/views/repositories/github/app";
import { setupLink } from "@/lib/views/repositories/setup/store";
import { clickHouseFailedRuns } from "./adapters/failed-runs";
import { type ApplyDeps, type CatalogPublisher, catalogPublisher } from "./apply";
import type { ProposeDeps } from "./draft";
import { promptDraftModelFromEnv } from "./model";
import type { ProposePayload } from "./queue";

/** The prompt edits wired to the database, ClickHouse, the model kit and GitHub (RTL-2303). */

/** `providers`: the project's organization's (ADR-0034). */
export function liveProposeDeps(
  payload: ProposePayload,
  providers: ProviderChoice = {},
): ProposeDeps {
  return {
    db: getDb(),
    runs: clickHouseFailedRuns(),
    model: promptDraftModelFromEnv(getConfig(), deploymentEnvironment(), providers.claude),
    now: () => new Date(),
    dailyBudgetUsd: DAILY_ORG_BUDGET_USD,
    actor: payload.requestedBy ?? "ratel",
    ...(payload.redraft ? { redraft: true } : {}),
    ...(payload.promptId ? { promptId: payload.promptId } : {}),
  };
}

export function liveApplyDeps(): ApplyDeps {
  const db = getDb();
  return {
    db,
    github: { app: configuredGitHubApp(), link: (projectId, id) => setupLink(projectId, id, db) },
    afterChange: (projectId) => queueFixRequestsReconcile(projectId),
  };
}

/** "Approve & publish" of a tested Catalog prompt edit: its shipment is recorded in the decision. */
export function liveCatalogPublisher(db = getDb()): CatalogPublisher {
  return catalogPublisher({
    db,
    recordShipment: async ({ projectId, fixId, version, shippedBy }, tx) => {
      await createFixShipment(
        {
          projectId,
          fixId,
          insightId: null,
          experimentId: null,
          version,
          notes: "Published from the proposed prompt edit (Approve & publish).",
          shippedBy,
        },
        tx,
      );
    },
  });
}
