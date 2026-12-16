import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  CLOUD_VMS_SCOPE,
  type CloudRemoteEndpointName,
  type CloudRemoteErrorCode,
  type ExecResponse,
  CLOUD_REMOTE_LIMITS as L,
  type Quota,
} from "@/lib/contracts/cloud-remote";
import { getLogger } from "@/lib/platform/logger";
import {
  type AnswerOf,
  type RatelCloudCall,
  type RatelCloudClient,
  RatelCloudError,
  RatelCloudUnavailable,
} from "@/lib/platform/ratel-cloud/client";
import { snapshotVersionId } from "../domain/snapshot-name";
import {
  type ExecRequest,
  type ExecResult,
  markVmCreated,
  ProviderAtCapacity,
  ProviderRefused,
  ProviderUnavailable,
  type SandboxProvider,
  type SnapshotInfo,
  type StartVmRequest,
  VM_START_TIMEOUT_MS,
  type WriteFileRequest,
} from "../ports/sandbox-provider";

/**
 * {@link SandboxProvider} on the VMs of Ratel Cloud (ADR-0015): the `/vms` and `/snapshots`
 * endpoints of the remote service, through the one client of `lib/platform/ratel-cloud`. Cloud
 * keeps the VMs and the snapshots of each `deploymentId` apart, so a list gives only those of this
 * deployment. A snapshot ref is the snapshot name, as for the other providers: the adapter finds
 * the opaque id of Cloud by the name. No message names the service, apart from the account reason
 * of a refused quota or of a service that is off: the operator chose Ratel Cloud by its key.
 */
export type RatelProviderOptions = {
  client: RatelCloudClient;
  /** The `deploymentId` of each VM and snapshot (`provider-from-env.ts`). */
  deploymentId: string;
  /** The wait between two polls. */
  pollMs?: number;
  /** The limit of a start: the create and the wait for `running`. */
  readyTimeoutMs?: number;
  /** The limit of a snapshot save. */
  snapshotTimeoutMs?: number;
  /** A larger file goes to an upload target. The contract takes up to 5 MiB inline. */
  inlineMaxBytes?: number;
};

/** The quota of the VMs at the same time: it frees itself, so it is "at capacity", not a refusal. */
const CONCURRENT_QUOTA = "concurrent_vms";
/**
 * The reason of each refusal that the same call gets again until an operator acts. Each names
 * Ratel Cloud, and none says to try again.
 */
const REFUSAL_REASONS: Readonly<Partial<Record<CloudRemoteErrorCode, string>>> = {
  unauthorized:
    "Ratel Cloud refused RATEL_CLOUD_API_KEY: the key is not valid. An operator sets a valid key on the server.",
  forbidden_scope: `Ratel Cloud refused the request: RATEL_CLOUD_API_KEY lacks the scope ${CLOUD_VMS_SCOPE}.`,
  budget_exceeded:
    "Ratel Cloud refused the request: the organization of RATEL_CLOUD_API_KEY reached its spend budget.",
  service_off:
    "Ratel Cloud refused the request: its VM service is not on for the organization of RATEL_CLOUD_API_KEY.",
  too_large:
    "Ratel Cloud refused the request: it is larger than the limits of Ratel Cloud allow. The same request gets the same refusal.",
  invalid: "Ratel Cloud refused the request as not valid. The same request gets the same refusal.",
};
/** The time of an answer beyond the time of the command. */
const EXEC_SLACK_S = 60;
/** The time that a job needs beyond its own timeout. */
const JOB_SLACK_S = 60;

const logger = getLogger("sandboxes/provider");

export function createRatelProvider(options: RatelProviderOptions): SandboxProvider {
  const { client, deploymentId } = options;
  const pollMs = options.pollMs ?? 2000;
  const inlineMax = Math.min(options.inlineMaxBytes ?? L.inlineFileBytes, L.inlineFileBytes);
  const call = async <N extends CloudRemoteEndpointName>(
    name: N,
    request?: RatelCloudCall<N>,
  ): Promise<AnswerOf<N>> => {
    try {
      return await client.call(name, request);
    } catch (error) {
      throw portError(error);
    }
  };
  /** The call, or null when Cloud does not have the resource. */
  const callOrMissing = async <N extends CloudRemoteEndpointName>(
    name: N,
    request?: RatelCloudCall<N>,
  ): Promise<AnswerOf<N> | null> => {
    try {
      return await call(name, request);
    } catch (error) {
      if (error instanceof ProviderRefused && error.status === 404) return null;
      throw error;
    }
  };

  const provider: SandboxProvider = {
    async startVm(request) {
      const deadline = Date.now() + (options.readyTimeoutMs ?? VM_START_TIMEOUT_MS);
      const fromSnapshotId = request.fromSnapshot
        ? await snapshotIdOf(request.fromSnapshot)
        : undefined;
      if (request.fromSnapshot && !fromSnapshotId)
        throw new ProviderRefused("The snapshot to start from is not there.", 404);
      const { vm } = await call("createVm", {
        body: createBody(request, deploymentId, fromSnapshotId ?? undefined),
      });
      try {
        await waitRunning(vm.id, vm.state, deadline);
        return { vmRef: vm.id };
      } catch (error) {
        await provider.deleteVm(vm.id).catch((failure: unknown) => {
          // The TTL of the VM still ends it.
          logger.warn({ vm_ref: vm.id, error_type: errorType(failure) }, "vm not deleted");
        });
        throw markVmCreated(error);
      }
    },

    async exec(vmRef, request) {
      const stdin = request.stdin;
      if (stdin === undefined || Buffer.byteLength(stdin) <= L.stdinBytes)
        return run(vmRef, request);
      // A stdin over the limit of the contract goes in a file.
      const path = `/tmp/ratel-stdin-${randomUUID()}`;
      const body = Buffer.from(stdin);
      await provider.writeFile(vmRef, { path, body, size: body.length });
      try {
        const command = `( ${request.command} ) < '${path}'`;
        return await run(vmRef, { command, timeoutS: request.timeoutS });
      } finally {
        await run(vmRef, { command: `rm -f '${path}'`, timeoutS: 30 }).catch((failure: unknown) => {
          logger.warn({ vm_ref: vmRef, error_type: errorType(failure) }, "stdin file not deleted");
        });
      }
    },

    async writeFile(vmRef, request) {
      const ids = { vmId: vmRef };
      if (request.size <= inlineMax) {
        const content = Buffer.from(await bytesOf(request.body)).toString("base64");
        await call("writeFile", { ids, body: { path: request.path, content } });
        return;
      }
      const { target } = await call("createUpload", {
        ids,
        body: { path: request.path, bytes: request.size },
      });
      try {
        await client.upload(target, request.body, request.size);
      } catch (error) {
        throw portError(error);
      }
    },

    async saveSnapshot(vmRef, name) {
      const deadline = Date.now() + (options.snapshotTimeoutMs ?? 30 * 60_000);
      let { snapshot } = await call("snapshotVm", { ids: { vmId: vmRef }, body: { name } });
      for (;;) {
        if (snapshot.state === "ready") return { snapshotRef: snapshot.name };
        if (snapshot.state === "failed")
          throw new ProviderUnavailable("The snapshot was not saved.");
        if (Date.now() > deadline)
          throw new ProviderUnavailable("The snapshot took too long to save.");
        await sleep(pollMs);
        ({ snapshot } = await call("getSnapshot", { ids: { snapshotId: snapshot.id } }));
      }
    },

    async deleteVm(vmRef) {
      await callOrMissing("deleteVm", { ids: { vmId: vmRef } });
    },

    async deleteSnapshot(snapshotRef) {
      const snapshotId = await snapshotIdOf(snapshotRef, { anyState: true });
      if (snapshotId) await callOrMissing("deleteSnapshot", { ids: { snapshotId } });
    },

    async vmStatus(vmRef) {
      const found = await callOrMissing("getVm", { ids: { vmId: vmRef } });
      return { state: found ? found.vm.state : "gone" };
    },

    async listVms(labels) {
      const label = Object.entries(labels).map(([key, value]) => `${key}=${value}`);
      const { vms } = await call("listVms", { query: { deploymentId, label } });
      return vms.map((vm) => ({
        vmRef: vm.id,
        labels: vm.labels,
        createdAt: new Date(vm.createdAt),
      }));
    },

    async listSnapshots() {
      const { snapshots } = await call("listSnapshots", { query: { deploymentId } });
      const found: SnapshotInfo[] = [];
      for (const snapshot of snapshots) {
        if (snapshot.state !== "ready") continue;
        const versionId = snapshotVersionId(deploymentId, snapshot.name);
        if (versionId) found.push({ snapshotRef: snapshot.name, versionId });
      }
      return found;
    },
  };

  /** The opaque id of the snapshot with this name in this deployment, or null. */
  async function snapshotIdOf(name: string, { anyState = false } = {}): Promise<string | null> {
    const { snapshots } = await call("listSnapshots", { query: { deploymentId } });
    const found = snapshots.find(
      (snapshot) => snapshot.name === name && (anyState || snapshot.state === "ready"),
    );
    return found?.id ?? null;
  }

  async function waitRunning(vmId: string, state: string, deadline: number): Promise<void> {
    for (let current = state; ; ) {
      if (current === "running") return;
      if (current !== "starting") throw new ProviderUnavailable("The sandbox did not start.");
      if (Date.now() > deadline)
        throw new ProviderUnavailable("The sandbox took too long to start.");
      await sleep(pollMs);
      current = (await call("getVm", { ids: { vmId } })).vm.state;
    }
  }

  /**
   * Runs one command. A command longer than the sync limit of the contract answers with a job,
   * and the adapter polls the job. A time longer than the contract allows (`execTimeoutS`) is cut
   * to it.
   */
  async function run(vmRef: string, request: ExecRequest): Promise<ExecResult> {
    const timeoutS = Math.min(Math.max(Math.ceil(request.timeoutS), 1), L.execTimeoutS);
    const ids = { vmId: vmRef };
    const answer = await call("execVm", {
      ids,
      body: { command: request.command, timeoutS, stdin: request.stdin },
      timeoutMs: (Math.min(timeoutS, L.syncExecS) + EXEC_SLACK_S) * 1000,
    });
    const deadline = Date.now() + (timeoutS + JOB_SLACK_S) * 1000;
    for (let current: ExecResponse = answer; ; ) {
      if (current.state === "done") {
        const { exitCode, stdout, stderr, timedOut } = current;
        return { exitCode, stdout, stderr, timedOut };
      }
      if (Date.now() > deadline) return { exitCode: null, stdout: "", stderr: "", timedOut: true };
      await sleep(pollMs);
      current = await call("getJob", { ids: { ...ids, jobId: current.jobId } });
    }
  }

  return provider;
}

/**
 * The error of the port for an error of the client. A quota of the organization and each code of
 * `REFUSAL_REASONS` are refusals with a reason that names Ratel Cloud, so the sandbox pages show
 * them as a setup notice and do not say to try again. The quota of VMs at the same time is "at
 * capacity". `not_found` stays a plain refusal: a VM that is gone.
 */
function portError(error: unknown): unknown {
  if (error instanceof RatelCloudUnavailable)
    return new ProviderUnavailable("The sandbox service did not answer.", { cause: error });
  if (!(error instanceof RatelCloudError)) return error;
  const { code, status } = error;
  const detail = `status ${status}, ${code}`;
  if (code === "quota_exceeded") {
    if (error.quota?.name === CONCURRENT_QUOTA) return new ProviderAtCapacity();
    return new ProviderRefused(
      `The sandbox service refused the call (${detail}).`,
      status,
      quotaReason(error.quota),
    );
  }
  return new ProviderRefused(
    `The sandbox service refused the call (${detail}).`,
    status,
    REFUSAL_REASONS[code],
  );
}

function quotaReason(quota: Quota | null): string {
  if (!quota) return "Ratel Cloud refused the request: the organization reached a quota.";
  const reset = quota.resetsAt ? ` It resets at ${quota.resetsAt}.` : "";
  return `Ratel Cloud refused the request: the organization reached its quota ${quota.name} (${quota.used} of ${quota.max}).${reset}`;
}

function createBody(
  request: StartVmRequest,
  deploymentId: string,
  fromSnapshotId: string | undefined,
) {
  return {
    deploymentId,
    purpose: request.purpose,
    ...(fromSnapshotId ? { fromSnapshotId } : {}),
    ttlS: Math.min(Math.max(Math.ceil(request.ttlS), 60), L.vmTtlS),
    labels: {
      ...request.labels,
      "ratel-project": request.projectId,
      "ratel-purpose": request.purpose,
    },
    network: {
      inbound: request.network.inbound,
      outbound:
        request.network.outbound.mode === "allow"
          ? { mode: "allow" as const, allow: [...request.network.outbound.allow] }
          : request.network.outbound,
    },
    keepSnapshots: request.keepSnapshots,
  };
}

async function bytesOf(body: WriteFileRequest["body"]): Promise<Uint8Array> {
  if (body instanceof Uint8Array) return body;
  const parts: Uint8Array[] = [];
  for await (const part of body) parts.push(part);
  return Buffer.concat(parts);
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
