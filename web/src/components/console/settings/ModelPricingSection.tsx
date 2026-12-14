import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import { Suspense } from "react";
import { ModelPricingTable } from "@/components/console/settings/ModelPricingTable";
import { SkeletonTable } from "@/components/console/settings/skeleton-parts";
import { seenModels } from "@/lib/ingest/model-pricing/seen-models-cache";
import { type ModelPricingRow, modelPricingRows } from "@/lib/ingest/model-pricing/settings";
import { loadPriceOverrides } from "@/lib/ingest/model-pricing/store";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { reportServerException } from "@/lib/platform/telemetry";

const logger = getLogger("settings/model-pricing");

/**
 * Settings > General > Model pricing (RC-482). Lists only the models this
 * project's calls used, each with the price it pays. The section's heading draws
 * at once; the table streams in behind its own Suspense, so the slow read of the
 * models used never holds back the rest of the tab.
 */
export function ModelPricingSection({ projectId, role }: { projectId: string; role: string }) {
  return (
    <Section
      title="Model pricing"
      description="What each model your agent calls costs, in USD per 1M tokens."
    >
      <Suspense fallback={<ModelPricingSkeleton />}>
        <ModelPricingBody projectId={projectId} canEdit={role === "admin"} />
      </Suspense>
    </Section>
  );
}

async function ModelPricingBody({ projectId, canEdit }: { projectId: string; canEdit: boolean }) {
  const rows = await loadRows(projectId);
  if (!rows)
    return (
      <Callout tone="danger" title="Couldn't load model prices">
        Reload the page in a moment. Costs elsewhere still use the saved prices.
      </Callout>
    );
  return <ModelPricingTable projectId={projectId} rows={rows} canEdit={canEdit} />;
}

/** The price table while it loads: its bordered frame, header rule and a few rows. */
function ModelPricingSkeleton() {
  return (
    <div role="status" aria-busy="true" className="rounded-lg border border-line bg-raised">
      <span className="sr-only">Loading model prices…</span>
      <div aria-hidden>
        <SkeletonTable rows={3} columns={7} />
      </div>
    </div>
  );
}

async function loadRows(projectId: string): Promise<ModelPricingRow[] | null> {
  try {
    const [seen, overrides] = await Promise.all([
      seenModels.get(projectId),
      loadPriceOverrides(projectId, getDb()),
    ]);
    return modelPricingRows(seen, overrides);
  } catch (err) {
    logger.error({ err, project_id: projectId }, "model prices unreadable");
    reportServerException(err, `project:${projectId}`, {
      project_id: projectId,
      operation: "model_pricing_load",
    });
    return null;
  }
}
