import { buttonVariants } from "@ratel/design-system/button-variants";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Section } from "@ratel/design-system/section";
import { Callout, EmptyState } from "@ratel/design-system/states";
import { Rocket } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { type OpenedShipment, ShipmentsTable } from "@/components/console/lineage/ShipmentsTable";
import {
  SHIP_DESCRIPTION,
  SHIP_TITLE,
  SHIPPED_TITLE,
  ShipSkeleton,
} from "@/components/console/lineage/ShipSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { shippedCrumbs } from "@/lib/console/crumbs";
import { revampForOrganization } from "@/lib/console/revamp-gate";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { evalGateEnabledFor } from "@/lib/views/eval-gate/gate";
import { fixHref } from "@/lib/views/fixes/href";
import { lineageShowsTraces } from "@/lib/views/lineage/plan";
import { loadShipments, type ShipmentRow } from "@/lib/views/lineage/shipments";
import { shipmentTrail } from "@/lib/views/lineage/trail";
import type { LineageRef } from "@/lib/views/lineage/types";

export const metadata = { title: "Ship" };

/**
 * Ship, the fourth stage (RC-45): what went live,
 * each with the fix it came from. Today that is applied description rewrites
 * and shipments recorded through lineage; RC-53 brings releases. Owned (ADR-0004): the
 * project comes from the console scope, and the eval gate is read from the environment.
 *
 * Synchronous, so the page's own skeleton (its real header) shows while the shipments load.
 */
export default function ShipPage(props: Parameters<typeof ShipPageContent>[0]) {
  return (
    <Suspense fallback={<ShipSkeleton />}>
      <ShipPageContent {...props} />
    </Suspense>
  );
}

async function ShipPageContent({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title={SHIP_TITLE}>
        Shipped changes appear once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const { projectId } = await params;
  const { project, organization } = await requireProjectScope(projectId);
  const distinctId = `project:${project.id}`;
  const revamp = await revampForOrganization(organization.id);
  const rawPeek = (await searchParams).peek;
  const peek = typeof rawPeek === "string" && rawPeek.length > 0 ? rawPeek : null;

  const shipments = await loadOrFallback<ShipmentRow[] | null>({
    operation: "ship_shipments",
    distinctId,
    fallback: null,
    load: () =>
      withStatementTimeout((db) => loadShipments(project.id, db), { operation: "ship_shipments" }),
  });
  // The opened shipment (`?peek=`, a row click or a link): its trail back to the run it started from (RC-71).
  const opened = peek ? (shipments?.find((row) => row.ref.id === peek) ?? null) : null;
  const trail: OpenedShipment | null = opened
    ? {
        id: opened.ref.id,
        trail: await loadOrFallback<LineageRef[]>({
          operation: "ship_lineage_chain",
          distinctId,
          fallback: opened.source ? [opened.source, opened.ref] : [opened.ref],
          load: async () => {
            const evals = await evalGateEnabledFor(organization).catch(() => false);
            return withStatementTimeout(
              (db) =>
                shipmentTrail(
                  opened.ref,
                  {
                    projectId: project.id,
                    traces: lineageShowsTraces(organization),
                    evals,
                    db,
                  },
                  opened.source,
                ),
              { operation: "ship_lineage_chain" },
            );
          },
        }),
      }
    : null;
  const fixes = fixHref(project.id);

  return (
    <Page>
      <PageHeader
        title={revamp ? SHIPPED_TITLE : SHIP_TITLE}
        crumbs={shippedCrumbs(project.id, revamp)}
        description={SHIP_DESCRIPTION}
      />
      <PageBody>
        {shipments === null ? (
          <Callout
            tone="danger"
            title="Shipped changes did not load"
            action={
              <Link
                href={`/project/${encodeURIComponent(project.id)}/ship`}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                Try again
              </Link>
            }
          >
            Reading them took too long. The rest of the console still works.
          </Callout>
        ) : shipments.length === 0 ? (
          <EmptyState
            icon={Rocket}
            title="Nothing shipped yet"
            description="A fix you apply or mark as shipped shows up here, linked to the fix it came from."
            action={
              <Link href={fixes} className={buttonVariants({ variant: "primary" })}>
                Open fixes
              </Link>
            }
          />
        ) : (
          <Section
            title={`${shipments.length} shipped ${shipments.length === 1 ? "change" : "changes"}`}
          >
            <ShipmentsTable
              projectId={project.id}
              rows={shipments}
              now={new Date().toISOString()}
              opened={trail}
            />
          </Section>
        )}
      </PageBody>
    </Page>
  );
}
