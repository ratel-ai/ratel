import type { snapshotName } from "../domain/snapshot-name";

/**
 * The service that runs virtual machines with Docker. A "prepare" VM loads an image and is saved
 * as a snapshot; a "smoke" VM starts from that snapshot and runs the smoke check of the version; a
 * "run" VM starts from that snapshot and runs one agent. Only a VM that got no secret is saved as
 * a snapshot (`vm-session.ts`). The developer never sees
 * which service it is, so no message of an error of this port names it. One provider serves one
 * deployment: it marks each VM that it starts as a VM of the deployment.
 */
export interface SandboxProvider {
  /**
   * Starts one VM and waits until it is ready (Docker answers). It ends in
   * {@link VM_START_TIMEOUT_MS} at most, plus the time of one call.
   */
  startVm(request: StartVmRequest): Promise<{ vmRef: string }>;
  /** Runs one shell command in the VM and waits for its end. */
  exec(vmRef: string, request: ExecRequest): Promise<ExecResult>;
  /** Writes a file of any size into the VM, under `/home/user` or `/tmp`. */
  writeFile(vmRef: string, request: WriteFileRequest): Promise<void>;
  /** Saves the disk of the VM as a named snapshot ("prepare") and waits until it is ready. */
  saveSnapshot(vmRef: string, name: string): Promise<{ snapshotRef: string }>;
  /** Deletes a VM. A VM that is not there is deleted. */
  deleteVm(vmRef: string): Promise<void>;
  /** Deletes a snapshot. A snapshot that is not there is deleted. */
  deleteSnapshot(snapshotRef: string): Promise<void>;
  vmStatus(vmRef: string): Promise<{ state: VmState }>;
  /** The VMs of this deployment that have all these labels. No VM of another deployment. */
  listVms(labels: Readonly<Record<string, string>>): Promise<VmInfo[]>;
  /**
   * The saved snapshots of the versions of this deployment: each name is
   * {@link snapshotName} of this deployment. No snapshot of another deployment, and no snapshot
   * with an old name (`rv-<version id>`).
   */
  listSnapshots(): Promise<SnapshotInfo[]>;
}

/** The longest time of a VM start, the create, the ready wait and the Docker wait included. */
export const VM_START_TIMEOUT_MS = 12 * 60_000;

export type StartVmRequest = {
  projectId: string;
  purpose: "prepare" | "smoke" | "run";
  /** True for a VM that builds an image from its source: it can need a larger machine than a run. */
  buildsSource?: boolean;
  /** The snapshot to start from. With none, the VM starts from the base image. */
  fromSnapshot?: string;
  /** The service deletes the VM after this time, if Ratel does not. */
  ttlS: number;
  labels: Readonly<Record<string, string>>;
  network: {
    inbound: "open" | "closed";
    outbound: { mode: "open" } | { mode: "deny" } | { mode: "allow"; allow: readonly string[] };
  };
  /** False for smoke and run VMs: no snapshot of them is kept, so none can be saved. */
  keepSnapshots: boolean;
};

export type ExecRequest = {
  /** A shell command. It must not hold a secret value: the service keeps command lines. */
  command: string;
  /** The command ends at this time. A time longer than the service allows still holds. */
  timeoutS: number;
  stdin?: string;
};

export type ExecResult = {
  /** Null when the command did not end by itself. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

export type WriteFileRequest = {
  path: string;
  body: AsyncIterable<Uint8Array> | Uint8Array;
  /** The bytes of the body. */
  size: number;
};

export type VmState = "starting" | "running" | "stopped" | "gone";

export type VmInfo = { vmRef: string; labels: Record<string, string>; createdAt: Date };

export type SnapshotInfo = { snapshotRef: string; versionId: string };

/** The mark of an error of `startVm` that came after the service made the VM. */
const VM_CREATED = Symbol("ratel.sandbox.vm_created");

/**
 * Marks an error of `startVm` that came after the service made the VM (it did not get ready in
 * time, it broke): that start used a start of the plan of the account. An adapter throws it so.
 */
export function markVmCreated<E>(error: E): E {
  if (error && typeof error === "object") Object.defineProperty(error, VM_CREATED, { value: true });
  return error;
}

/**
 * True when the service refused to make the VM: a rate limit, a full account or a refusal, before
 * any VM. Only such a start gives its unit of the VM start budgets back. A network error or a
 * timeout can come after the service made the VM, so it keeps its unit.
 */
export function vmNotCreated(error: unknown): boolean {
  const refused =
    error instanceof ProviderRateLimited ||
    error instanceof ProviderAtCapacity ||
    error instanceof ProviderRefused;
  return refused && !(VM_CREATED in error);
}

/** Too many calls or starts. Try again after `retryAfterS` seconds, when known. */
export class ProviderRateLimited extends Error {
  constructor(
    message: string,
    readonly retryAfterS: number | null,
  ) {
    super(message);
    this.name = "ProviderRateLimited";
  }
}

/** The account runs as many VMs at once as it can. */
export class ProviderAtCapacity extends Error {
  constructor(message = "The sandbox service runs as many machines as the account allows.") {
    super(message);
    this.name = "ProviderAtCapacity";
  }
}

/** The service did not answer or did not work (a 5xx, a network error, a VM that did not start). */
export class ProviderUnavailable extends Error {
  constructor(
    message = "The sandbox service did not work. Try again later.",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ProviderUnavailable";
  }
}

/** The service refused the call (billing, permission, a bad request). Trying again does not help. */
export class ProviderRefused extends Error {
  constructor(
    message: string,
    readonly status: number,
    /**
     * The reason of a refusal of the account in the words of the adapter, for the developer, in
     * place of the reason of its status. Only an adapter on a service that the operator chose by
     * name (Ratel Cloud) names its service here.
     */
    readonly accountReason?: string,
    /**
     * The error code of the service, when it is safe to log and show: a plain word with no text
     * of the service and no name of the service. The log of a refusal keeps it.
     */
    readonly code?: string,
  ) {
    super(message);
    this.name = "ProviderRefused";
  }
}

/** Why the service refused the account, by its HTTP status, in words that name no provider. */
const ACCOUNT_REFUSALS: Readonly<Record<number, string>> = {
  401: "the sandbox account key is not valid",
  402: "the sandbox account is not active",
  403: "the sandbox account lacks a permission",
};

/**
 * The reason of a refusal of the account (401, 402, 403, or one with an `accountReason`) for the
 * developer, or null for another error. It gives no advice to try again: the same call gets the
 * same refusal until an operator acts. It names no provider, apart from an `accountReason` of
 * Ratel Cloud. Another refusal (e.g. a 404 or 409 of a VM that is gone) is an infrastructure
 * failure for the caller.
 */
export function accountRefusedReason(error: unknown): string | null {
  if (!(error instanceof ProviderRefused)) return null;
  if (error.accountReason) return error.accountReason;
  const why = ACCOUNT_REFUSALS[error.status];
  return why ? `The sandbox service refused the request: ${why}.` : null;
}

/**
 * The fields of a log line of a refusal of the account: its status and its safe code, never its
 * message (the logger hides the message of an error with an `accountReason`). Null for another
 * error, also for a refusal that is an infrastructure failure (a 404 or 409 of a VM that is gone):
 * that one keeps its error log.
 */
export function refusalLogFields(
  error: unknown,
): { provider_status: number; provider_code: string | null } | null {
  if (!(error instanceof ProviderRefused) || !accountRefusedReason(error)) return null;
  return { provider_status: error.status, provider_code: error.code ?? null };
}

/** The version cannot build. The message is for the developer. */
export class BuildFailed extends Error {}
