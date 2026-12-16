import type { ClickHouseClient } from "@clickhouse/client";
import { chTimeOf, writeVersion } from "@/lib/platform/clickhouse/only";
import { registerTelemetryTable } from "@/lib/platform/clickhouse/upkeep";
import { type CopyDb, type CopyRow, insertClickHouseRows } from "@/lib/platform/clickhouse/write";
import { getOrganizationById, type Organization } from "@/lib/platform/organizations";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The names of the projects and their organizations in ClickHouse (`project_names`), so that a
 * query of the people who run the deployment groups by customer. The whole list is written on each
 * run: it is small, a rename needs no write site, and the first run fills the table. A project that
 * Postgres no longer has is written as a delete. RQL has no grant on the table.
 */

const TABLE = "project_names";

registerTelemetryTable({ table: TABLE });

export async function syncProjectNames(
  client: ClickHouseClient,
  db: CopyDb,
  getOrganization: (id: string) => Promise<Organization | null> = getOrganizationById,
): Promise<{ projects: number; removed: number }> {
  const version = writeVersion();
  const updatedAt = chTimeOf(new Date());
  const current = await db
    .select({
      id: projects.id,
      name: projects.name,
      slug: projects.slug,
      organizationId: projects.organizationId,
      isDemo: projects.isDemo,
    })
    .from(projects);

  const organizationNames = new Map<string, string>();
  for (const { organizationId } of current) {
    if (organizationNames.has(organizationId)) continue;
    organizationNames.set(organizationId, (await getOrganization(organizationId))?.name ?? "");
  }

  const rows: CopyRow[] = current.map((project) => ({
    project_id: project.id,
    project_name: project.name,
    project_slug: project.slug,
    organization_id: project.organizationId,
    organization_name: organizationNames.get(project.organizationId) ?? "",
    is_demo: project.isDemo,
    updated_at: updatedAt,
    version,
    is_deleted: 0,
    _key: project.id,
  }));

  const result = await client.query({
    query: `SELECT project_id FROM ${TABLE} FINAL`,
    format: "JSONEachRow",
  });
  const live = new Set(current.map((project) => project.id));
  const removed = (await result.json<{ project_id: string }>())
    .map((row) => row.project_id)
    .filter((id) => !live.has(id));
  for (const id of removed) {
    rows.push({ project_id: id, updated_at: updatedAt, version, is_deleted: 1, _key: id });
  }

  await insertClickHouseRows(client, TABLE, rows);
  return { projects: current.length, removed: removed.length };
}
