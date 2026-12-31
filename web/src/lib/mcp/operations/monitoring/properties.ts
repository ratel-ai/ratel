import { z } from "zod";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import type { OrgLimitView } from "@/lib/contracts/entitlements";
import type { AttributeMappings } from "@/lib/ingest/attribute-mappings/concepts";
import { decisionKeys } from "@/lib/ingest/attribute-mappings/decision";
import { loadAttributeMappings } from "@/lib/ingest/attribute-mappings/store";
import { changeTraceProperty, type TracePropertyResult } from "@/lib/ingest/properties/actions";
import {
  type IndexAllowance,
  indexAllowance,
  userIndexedCount,
} from "@/lib/ingest/properties/limit";
import { listTraceProperties, type TraceProperty } from "@/lib/ingest/properties/store";
import { forbidden, invalidParams, McpOperationError, needsPerson } from "@/lib/mcp/errors";
import { projectScoped } from "@/lib/mcp/operations/params";
import { consoleUrl } from "@/lib/mcp/public-origin";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { tracePropertyStorage } from "@/lib/synthesis/traces/property-storage";
import { callerRole, defaultMonitoringDeps, type MonitoringDeps, observeChange } from "./deps";

/**
 * The trace properties of a project (RTL-395), as Settings > General > Trace properties shows
 * and changes them: `list_trace_properties` and `change_trace_property`. The change calls the
 * console's own action (`changeTraceProperty`).
 */

export interface PropertyOperationDeps {
  storage(db: ReturnType<MonitoringDeps["db"]>): ReturnType<typeof tracePropertyStorage>;
  /** The organization the limit is read from. */
  organization(projectId: string): Promise<OrgLimitView | null>;
}

export const defaultPropertyOperationDeps: PropertyOperationDeps = {
  storage: (db) => tracePropertyStorage(db),
  organization: (projectId) => getOrganizationByProjectId(projectId),
};

const SOURCES = {
  standard: "standard: Ratel indexes it by itself, with no limit",
  user: "your own: an organization admin indexes it, within the limit of the project",
} as const;

export function propertyReadOperations(
  deps: MonitoringDeps = defaultMonitoringDeps,
  propertyDeps: PropertyOperationDeps = defaultPropertyOperationDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "list_trace_properties",
      domain: "observability",
      title: "List the trace properties",
      description:
        "The attribute keys a project's traces carry, each with its state (indexed: its value is on every trace, for filters and group-bys; detected: only the name is known) and source (standard: Ratel indexes it; user: the project's own, indexed by a person). indexing: how many of its own are indexed, their limit, and what to do when it is full. change_trace_property changes one.",
      keywords: ["trace properties", "custom properties", "attributes", "indexed keys"],
      scope: "project",
      mutates: false,
      contentAccess: "none",
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const { projectId } = ctx;
        const [properties, mappings] = await Promise.all([
          listTraceProperties(projectId, deps.db()),
          loadAttributeMappings(projectId, deps.db()),
        ]);
        return {
          data: shown(
            projectId,
            properties,
            indexAllowance(await organizationOf(ctx, propertyDeps), userIndexedCount(properties)),
            mappings,
          ),
          hint: "An organization admin indexes a detected key, or stops or erases one, with change_trace_property. get_attribute_mapping shows and previews the keys of the session id.",
        };
      },
    }),
  ];
}

export function propertyWriteOperations(
  deps: MonitoringDeps = defaultMonitoringDeps,
  propertyDeps: PropertyOperationDeps = defaultPropertyOperationDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "change_trace_property",
      domain: "writes",
      title: "Change a trace property",
      description:
        "Index, stop or erase a trace property (organization admins only). index: new traces keep its value and stored ones are filled; one of the project's own needs room under its limit (see indexing in list_trace_properties), a standard one does not. stop: no new values (erase: true removes the stored ones too). erase: removes the stored values of a stopped one.",
      keywords: ["index property", "stop indexing", "erase property values", "custom property"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        action: z.enum(["index", "stop", "erase"]),
        name: z
          .string()
          .min(1)
          .max(200)
          .describe("The property, as list_trace_properties names it."),
        erase: z.boolean().optional().describe("With stop: also erase the stored values."),
      }),
      async execute(ctx, params) {
        const { projectId } = ctx;
        if (params.erase !== undefined && params.action !== "stop")
          throw invalidParams("erase goes with action stop only.");
        const change =
          params.action === "stop"
            ? { action: params.action, name: params.name, erase: params.erase }
            : { action: params.action, name: params.name };
        const result = await changeTraceProperty(projectId, change, {
          ...propertyDeps.storage(deps.db()),
          findProjectScope: async () => scopeOf(ctx, propertyDeps),
          // A support session is a browser's.
          isRestricted: async () => false,
          observe: observeChange(deps, ctx, "project_settings_updated"),
        });
        if (!result.ok) throw refusalOf(result);
        const done = result.erased
          ? `${result.property.name}: erased from ${result.erased.traces} traces and ${result.erased.spans} spans.`
          : `${result.property.name}: ${result.property.state}.`;
        return {
          data: {
            summary: result.filling ? `${done} The stored traces are being filled.` : done,
            property: row(result.property),
            ...(result.erased ? { erased: result.erased } : {}),
            filling: result.filling ?? false,
            href: projectSettingsRoot(projectId),
          },
          hint: "list_trace_properties shows every property and its state.",
        };
      },
    }),
  ];
}

async function scopeOf(ctx: OperationContext, deps: PropertyOperationDeps) {
  const organization = await organizationOf(ctx, deps);
  return { project: { id: ctx.projectId }, organization, role: callerRole(ctx) };
}

async function organizationOf(
  ctx: OperationContext,
  deps: PropertyOperationDeps,
): Promise<OrgLimitView> {
  return (await deps.organization(ctx.projectId)) ?? { id: ctx.organizationId ?? "" };
}

/** The action's refusal as the tool's error: at the limit, a quota with the notice and its action. */
function refusalOf(refusal: Extract<TracePropertyResult, { ok: false }>): McpOperationError {
  const { reason, error: message } = refusal;
  if (reason === "forbidden") return forbidden(message);
  if (reason === "not_found") return new McpOperationError("not_found", message);
  if (reason !== "limit") return invalidParams(message);
  if (!refusal.action) return new McpOperationError("quota_exceeded", message, { reason });
  const { label, href } = refusal.action;
  return needsPerson("quota_exceeded", message, {
    reason,
    personStep: label,
    // A path is a page of the console; an address of its own stays as it is.
    consoleUrl: href.startsWith("/") ? consoleUrl(href) : href,
  });
}

function shown(
  projectId: string,
  properties: readonly TraceProperty[],
  indexing: IndexAllowance,
  mappings: AttributeMappings,
) {
  const { session, decision = [] } = mappings;
  const mapped = [
    ...(session ? [{ concept: "session", keys: session }] : []),
    ...decision.map((mapping) => ({
      concept: "decision",
      name: mapping.name,
      keys: decisionKeys(mapping).map(({ key }) => key),
    })),
  ];
  const active = [
    ...(session ? [` The session id comes from ${session.join(", then ")} first.`] : []),
    ...decision.map(({ name }) => ` The session replay shows the decision ${name}.`),
  ];
  const indexed = properties.filter((property) => property.state === "indexed");
  return {
    summary: `${
      properties.length === 0
        ? "No trace property yet: keys show up once traces arrive."
        : `${properties.length} trace properties, ${indexed.length} indexed: ${indexed.map((property) => property.name).join(", ") || "none"}.`
    } ${roomOf(indexing)}${active.join("")}`,
    count: properties.length,
    indexing: {
      ...indexing,
      // JSON has no Infinity: null is no limit.
      limit: Number.isFinite(indexing.limit) ? indexing.limit : null,
    },
    rows: properties.map(row),
    mappings: mapped,
    href: projectSettingsRoot(projectId),
  };
}

/** How many of the project's own are indexed, and the notice when there is no room for one more. */
function roomOf({ used, limit, notice }: IndexAllowance): string {
  if (notice) return notice.message;
  const allowed = Number.isFinite(limit) ? `the limit is ${limit}` : "there is no limit";
  return `Of the project's own, ${used} are indexed and ${allowed}.`;
}

function row(property: TraceProperty) {
  return {
    name: property.name,
    state: property.state,
    source: property.source,
    sourceMeans: SOURCES[property.source],
    column: property.column,
    lastSeenAt: property.lastSeenAt.toISOString(),
    seenCount: property.seenCount,
    valuesStored: property.indexedAt !== null && property.column === null,
  };
}
