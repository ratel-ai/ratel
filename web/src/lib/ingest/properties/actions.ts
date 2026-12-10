import { z } from "zod";
import type { LimitNotice, OrgLimitView } from "@/lib/contracts/entitlements";
import type { IndexAllowance } from "./limit";
import type { PropertyState } from "./schema";
import type { TraceProperty } from "./store";

/**
 * Index a trace property, stop it, or erase its stored values: what Settings > General > Trace
 * properties and `change_trace_property` both call. An organization admin, outside a support
 * session. A key of the user's own is indexed while the project has room (`limit.ts`); a standard
 * property has no limit.
 */

export type TracePropertyChange =
  | { action: "index"; name: string }
  | { action: "stop"; name: string; erase?: boolean }
  | { action: "erase"; name: string };

/** Why a change was refused: the MCP tool maps it to its error code. */
export type TracePropertyRefusal = "forbidden" | "not_found" | "limit" | "invalid";

export type TracePropertyResult =
  | {
      ok: true;
      property: TraceProperty;
      /** What an erase removed. Absent when nothing was erased. */
      erased?: { spans: number; traces: number };
      /** The stored traces of the raw store's window are being filled. */
      filling?: boolean;
    }
  | { ok: false; reason: Exclude<TracePropertyRefusal, "limit">; error: string }
  /** No room for one more: the notice of the edition, and its action. */
  | { ok: false; reason: "limit"; error: string; action: LimitNotice["action"] };

export interface TracePropertyActionDeps {
  findProjectScope(projectId: string): Promise<{
    project: { id: string };
    organization: OrgLimitView;
    role: string | null;
  } | null>;
  /** An admin support session may look but not change. */
  isRestricted(): Promise<boolean>;
  /** Whether the project has room for one more property of its own, and the notice when not. */
  allowance(projectId: string, organization: OrgLimitView): Promise<IndexAllowance>;
  find(projectId: string, name: string): Promise<TraceProperty | null>;
  setState(projectId: string, name: string, state: PropertyState): Promise<TraceProperty | null>;
  /** Remove the property's values from the project's spans and trace summaries. */
  erase(projectId: string, name: string): Promise<{ spans: number; traces: number }>;
  /** Start the fill of the traces the raw store still holds. */
  fill(projectId: string, names: string[]): Promise<void>;
  observe(fields: {
    project_id: string;
    organization_id: string;
    field: "trace_properties";
    action: TracePropertyChange["action"];
  }): Promise<void>;
}

const name = z.string().trim().min(1, "Name the property.").max(200);
const changeSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("index"), name }),
  z.strictObject({ action: z.literal("stop"), name, erase: z.boolean().optional() }),
  z.strictObject({ action: z.literal("erase"), name }),
]);

export async function changeTraceProperty(
  projectId: string,
  raw: unknown,
  deps: TracePropertyActionDeps,
): Promise<TracePropertyResult> {
  const scope = await deps.findProjectScope(projectId);
  if (!scope || scope.role !== "admin")
    return refuse("forbidden", "Only organization admins can change the trace properties.");
  if (await deps.isRestricted())
    return refuse("forbidden", "A support session cannot change settings.");
  const parsed = changeSchema.safeParse(raw);
  if (!parsed.success)
    return refuse("invalid", parsed.error.issues[0]?.message ?? "The change is invalid.");
  const change = parsed.data;
  const id = scope.project.id;
  const property = await deps.find(id, change.name);
  if (!property)
    return refuse("not_found", `This project's traces carry no property ${change.name}.`);

  const result = await apply(change, property, id, scope.organization, deps);
  if (result.ok)
    await deps.observe({
      project_id: id,
      organization_id: scope.organization.id,
      field: "trace_properties",
      action: change.action,
    });
  return result;
}

async function apply(
  change: TracePropertyChange,
  property: TraceProperty,
  projectId: string,
  organization: OrgLimitView,
  deps: TracePropertyActionDeps,
): Promise<TracePropertyResult> {
  if (change.action === "index") {
    if (property.state === "indexed") return { ok: true, property };
    if (property.source === "user") {
      const { notice } = await deps.allowance(projectId, organization);
      if (notice)
        return { ok: false, reason: "limit", error: notice.message, action: notice.action };
    }
    const indexed = await deps.setState(projectId, property.name, "indexed");
    if (!indexed)
      return refuse("not_found", `This project's traces carry no property ${property.name}.`);
    if (property.column) return { ok: true, property: indexed };
    await deps.fill(projectId, [property.name]);
    return { ok: true, property: indexed, filling: true };
  }
  if (property.column)
    return refuse(
      "invalid",
      `${property.name} is a column of every trace: it is always kept and cannot be stopped.`,
    );
  if (change.action === "erase" && property.state === "indexed")
    return refuse("invalid", `Stop indexing ${property.name} before you erase its values.`);
  const stopped =
    property.state === "indexed"
      ? await deps.setState(projectId, property.name, "detected")
      : property;
  if (!stopped)
    return refuse("not_found", `This project's traces carry no property ${property.name}.`);
  if (change.action === "stop" && !change.erase) return { ok: true, property: stopped };
  const erased = await deps.erase(projectId, property.name);
  // Its values are gone: it holds none any more.
  return { ok: true, property: { ...stopped, indexedAt: null }, erased };
}

function refuse(
  reason: Exclude<TracePropertyRefusal, "limit">,
  error: string,
): TracePropertyResult {
  return { ok: false, reason, error };
}
