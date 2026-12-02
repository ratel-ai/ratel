/**
 * The VMs that the Cloud edition serves to a self-hosted install (ADR-0015). The core runs the VM
 * service (the sandbox provider) and lends it to the edition through `CoreServices.remoteVms`.
 * This is the part of the sandbox provider (`views/sandboxes/ports/sandbox-provider.ts`) that the
 * remote service uses, so the edition needs no import of the core's views.
 *
 * The lent provider has its own deployment id: the sweeps of the core's own sandboxes never see
 * a remote VM, and the remote sweep never sees a VM of the core.
 *
 * A failure is an `Error` with one of these names: `ProviderRateLimited` (with `retryAfterS`),
 * `ProviderAtCapacity`, `ProviderUnavailable`, `ProviderRefused` (with `status`). No message
 * names the service that runs the VM.
 */
export type RemoteVmProvider = {
  /** Starts one VM and waits until it is ready: at most 12 minutes. */
  startVm(request: RemoteVmStartRequest): Promise<{ vmRef: string }>;
  /** Runs one shell command and waits for its end. A long command runs as a job of the VM. */
  exec(vmRef: string, request: RemoteVmExecRequest): Promise<RemoteVmExecResult>;
  /** Writes a file of any size under `/home/user` or `/tmp`. */
  writeFile(
    vmRef: string,
    request: { path: string; body: AsyncIterable<Uint8Array> | Uint8Array; size: number },
  ): Promise<void>;
  /** Saves the disk of the VM as a named snapshot and waits until it is ready. */
  saveSnapshot(vmRef: string, name: string): Promise<{ snapshotRef: string }>;
  /** A VM that is not there is deleted. */
  deleteVm(vmRef: string): Promise<void>;
  /** A snapshot that is not there is deleted. */
  deleteSnapshot(snapshotRef: string): Promise<void>;
  vmStatus(vmRef: string): Promise<{ state: "starting" | "running" | "stopped" | "gone" }>;
  /** The VMs of the remote deployment that have all these labels. */
  listVms(
    labels: Readonly<Record<string, string>>,
  ): Promise<{ vmRef: string; labels: Record<string, string>; createdAt: Date }[]>;
};

export type RemoteVmStartRequest = {
  /** The project of the key that asked: the provider labels the VM with it. */
  projectId: string;
  purpose: "prepare" | "smoke" | "run";
  /** A snapshot ref of the provider, never one that a client sent. */
  fromSnapshot?: string;
  ttlS: number;
  labels: Readonly<Record<string, string>>;
  network: {
    inbound: "open" | "closed";
    outbound: { mode: "open" } | { mode: "deny" } | { mode: "allow"; allow: readonly string[] };
  };
  keepSnapshots: boolean;
};

export type RemoteVmExecRequest = { command: string; timeoutS: number; stdin?: string };

export type RemoteVmExecResult = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};
