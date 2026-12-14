import { SUPPORT_SESSION_RESTRICTED_MESSAGE } from "@/lib/platform/support-session-policy";
import { type ConnectAccess, connectScopes, SEND_ONLY } from "./access";
import { CONNECT_TTL_MS, generateConnectCode, hashConnectSecret, parseUserCode } from "./codes";
import type { ConnectProject } from "./handlers";
import type { ConnectGrant, NewConnectGrant } from "./schema";

/**
 * The console's half of `ratel connect`: a person mints a connect code for a project, and approves
 * or denies a device on /connect. Both are a person's consent to give a machine a key, so neither
 * has an MCP operation (`parity.ts`). Pure logic with its effects passed in; the server actions
 * wire the real ones.
 */

export type ConnectScope = { project: ConnectProject; userId: string };

export interface ConnectConsoleDeps {
  now(): Date;
  /** The project, when the signed-in person is a member of its organization. */
  findScope(projectId: string): Promise<ConnectScope | null>;
  /** The signed-in person, for a decision that names no project. */
  currentUserId(): Promise<string | null>;
  /** A support session: no credential is minted or handed out in one. */
  actingAs(): Promise<unknown>;
  enabledFor(project: ConnectProject): Promise<boolean>;
  /** Why the organization may not be given a new key now, or null (`api-key-creation.ts`). */
  keyCreationRefusal(organizationId: string, projectId: string): Promise<string | null>;
  insert(input: NewConnectGrant): Promise<ConnectGrant>;
  findPendingDevice(userCode: string, now: Date): Promise<ConnectGrant | null>;
  decideDevice(
    id: string,
    decision:
      | { status: "approved"; projectId: string; decidedBy: string }
      | { status: "denied"; decidedBy: string },
    now: Date,
  ): Promise<ConnectGrant | null>;
}

export type MintConnectCodeState =
  | { ok: true; code: string; expiresAt: string }
  | { ok: false; error: string };

const UNAVAILABLE = "Connecting an agent is not available for this project.";

/**
 * A single-use code for this project, good for 15 minutes; only its hash is kept, with the scopes
 * its key gets (`access`: what the person allowed beyond sending traces).
 */
export async function mintConnectCode(
  projectId: string,
  deps: ConnectConsoleDeps,
  access: ConnectAccess = SEND_ONLY,
): Promise<MintConnectCodeState> {
  if (await deps.actingAs()) return { ok: false, error: SUPPORT_SESSION_RESTRICTED_MESSAGE };
  const scope = typeof projectId === "string" ? await deps.findScope(projectId) : null;
  if (!scope) return { ok: false, error: "Project not found." };
  if (!(await deps.enabledFor(scope.project))) return { ok: false, error: UNAVAILABLE };
  const refusal = await deps.keyCreationRefusal(scope.project.organizationId, scope.project.id);
  if (refusal) return { ok: false, error: refusal };

  const now = deps.now();
  const code = generateConnectCode();
  const expiresAt = new Date(now.getTime() + CONNECT_TTL_MS);
  await deps.insert({
    kind: "code",
    secretHash: hashConnectSecret(code),
    projectId: scope.project.id,
    createdBy: scope.userId,
    createdAt: now,
    expiresAt,
    scopes: connectScopes({ sandboxes: access?.sandboxes === true }),
  });
  return { ok: true, code, expiresAt: expiresAt.toISOString() };
}

/** What /connect shows about a device before the person decides. */
export type PendingDeviceView = {
  userCode: string;
  client: string | null;
  host: string | null;
  requestedFrom: string | null;
  requestedAt: string;
  expiresAt: string;
};

export async function readPendingDevice(
  rawUserCode: unknown,
  deps: Pick<ConnectConsoleDeps, "now" | "findPendingDevice">,
): Promise<PendingDeviceView | null> {
  const userCode = parseUserCode(rawUserCode);
  if (!userCode) return null;
  const device = await deps.findPendingDevice(userCode, deps.now());
  if (!device) return null;
  return {
    userCode,
    client: device.client,
    host: device.host,
    requestedFrom: device.requestedFrom,
    requestedAt: device.createdAt.toISOString(),
    expiresAt: device.expiresAt.toISOString(),
  };
}

export type DecideDeviceInput =
  | { userCode: string; decision: "approve"; projectId: string }
  | { userCode: string; decision: "deny" };

export type DecideDeviceState =
  | { ok: true; decision: "approved" | "denied"; projectId?: string; projectName?: string }
  | { ok: false; error: string };

const NOT_WAITING =
  "No device is waiting for this code. It may have expired, or been decided already.";

/** Approve a device for a project, or deny it. Decided once. */
export async function decideConnectDevice(
  input: DecideDeviceInput,
  deps: ConnectConsoleDeps,
): Promise<DecideDeviceState> {
  if (await deps.actingAs()) return { ok: false, error: SUPPORT_SESSION_RESTRICTED_MESSAGE };
  const userCode = parseUserCode(input?.userCode);
  if (!userCode) return { ok: false, error: "That is not a device code. It looks like WDJB-MJHT." };
  const now = deps.now();

  if (input.decision === "deny") {
    const userId = await deps.currentUserId();
    if (!userId) return { ok: false, error: "Your session has expired. Sign in again." };
    const device = await deps.findPendingDevice(userCode, now);
    if (!device) return { ok: false, error: NOT_WAITING };
    const denied = await deps.decideDevice(device.id, { status: "denied", decidedBy: userId }, now);
    return denied ? { ok: true, decision: "denied" } : { ok: false, error: NOT_WAITING };
  }

  const scope = typeof input.projectId === "string" ? await deps.findScope(input.projectId) : null;
  if (!scope) return { ok: false, error: "Project not found." };
  if (!(await deps.enabledFor(scope.project))) return { ok: false, error: UNAVAILABLE };
  const refusal = await deps.keyCreationRefusal(scope.project.organizationId, scope.project.id);
  if (refusal) return { ok: false, error: refusal };
  const device = await deps.findPendingDevice(userCode, now);
  if (!device) return { ok: false, error: NOT_WAITING };
  const approved = await deps.decideDevice(
    device.id,
    { status: "approved", projectId: scope.project.id, decidedBy: scope.userId },
    now,
  );
  return approved
    ? {
        ok: true,
        decision: "approved",
        projectId: scope.project.id,
        projectName: scope.project.name,
      }
    : { ok: false, error: NOT_WAITING };
}

export interface CreateAndApproveDeps extends ConnectConsoleDeps {
  /** Whether `agentConnect` is on for the organization the project would go to. */
  organizationEnabled(organizationId: string): Promise<boolean>;
  /** The console's project creation (name rules, plan cap, refusals), with no key. */
  createProject(input: {
    name: string;
    organizationId: string;
  }): Promise<{ ok: true; id: string } | { ok: false; error: string }>;
}

/**
 * /connect with no project for the device yet: a new project, and the device approved for it, in
 * one consent. Nothing is made for a device that is not waiting. The MCP `create_project` makes
 * the same project; the approval stays a person's (`parity.ts`).
 */
export async function createProjectAndApproveDevice(
  input: { userCode: string; name: string; organizationId: string },
  deps: CreateAndApproveDeps,
): Promise<DecideDeviceState> {
  if (await deps.actingAs()) return { ok: false, error: SUPPORT_SESSION_RESTRICTED_MESSAGE };
  const userCode = parseUserCode(input?.userCode);
  if (!userCode) return { ok: false, error: "That is not a device code. It looks like WDJB-MJHT." };
  const organizationId = typeof input.organizationId === "string" ? input.organizationId : "";
  if (!organizationId || !(await deps.organizationEnabled(organizationId))) {
    return { ok: false, error: UNAVAILABLE };
  }
  if (!(await deps.findPendingDevice(userCode, deps.now()))) {
    return { ok: false, error: NOT_WAITING };
  }
  const created = await deps.createProject({
    name: typeof input.name === "string" ? input.name : "",
    organizationId,
  });
  if (!created.ok) return created;
  return decideConnectDevice({ userCode, decision: "approve", projectId: created.id }, deps);
}
