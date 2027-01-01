import { randomBytes, randomUUID } from "node:crypto";
import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import type { UsageLimitsPort, UsageRefusal, UsageSubject } from "@/lib/contracts/usage-limits";
import { hashApiKey } from "@/lib/platform/api-keys";
import { getLogger } from "@/lib/platform/logger";
import type { SealedSecretsKey } from "@/lib/platform/sealed-secrets";
import { storable } from "@/lib/platform/storable";
import {
  type ContainerRun,
  DEFAULT_TIMEOUT_S,
  failedBeforeContainer,
  runContainer,
} from "./container-run";
import { secretNamesOf } from "./domain/config";
import {
  buildRunRequest,
  MAX_REQUEST_BYTES,
  NOT_STARTED,
  type RunRequest,
  refusedChoice,
  type SandboxRun,
  type ToolChoice,
  type ToolFixture,
} from "./domain/run";
import type { SandboxVersion } from "./domain/version";
import { fitsInVm } from "./domain/vm-memory";
import { imageTag, NOT_CONFIGURED_REASON } from "./image-build-job";
import type { RunOutcome, RunStore } from "./ports/run-store";
import {
  accountRefusedReason,
  ProviderAtCapacity,
  ProviderRateLimited,
  ProviderRefused,
  ProviderUnavailable,
  refusalLogFields,
  type SandboxProvider,
  type StartVmRequest,
  VM_START_TIMEOUT_MS,
  vmNotCreated,
} from "./ports/sandbox-provider";
import type { SecretStore } from "./ports/secret-store";
import type { VersionStore } from "./ports/version-store";
import type { RunVm, VmClaim, VmStore } from "./ports/vm-store";
import { openSecretValues } from "./secret-values";
import { agentVmNetwork, attachVmSession, startVmSession, type VmSession } from "./vm-session";
import { recordVmStart, vmStartCheck } from "./vm-starts";

/**
 * Starts runs and reads them. A run gets a warm VM of its version, or a new one, and a new
 * container in it. The start answers at once; the VM, the container and the request run after it
 * (`background`).
 */
export type RunDeps = {
  runs: RunStore;
  vms: VmStore;
  versions: Pick<VersionStore, "get">;
  secrets: Pick<SecretStore, "readSealed">;
  provider: SandboxProvider | null;
  limits: UsageLimitsPort;
  sealingKey: () => SealedSecretsKey;
  /** The address at which a container reaches this deployment. */
  callbackUrl: () => string;
  now: () => Date;
  /** Runs the long part of a run after the start returns. It must not throw. */
  background: (work: () => Promise<void>) => void;
  /** Waits between two reads of a VM that starts. Default: a timer. */
  sleep?: (ms: number) => Promise<void>;
};

export type StartRunOptions = {
  projectId: string;
  organizationId: string;
  /** Who or what starts it. */
  requestedBy: string;
  params?: Record<string, unknown>;
  /** The mode of each tool. A tool has its mode of ratel.yaml when it is not here. */
  tools?: ToolChoice;
  fixtures?: ToolFixture[];
  /**
   * The prompt version (a `prompt_versions` id) that the run's agent-config reads get for each
   * prompt name, instead of the live one (RTL-2304). A fix test's baseline and candidate.
   */
  promptPins?: Record<string, string>;
  /**
   * Refuses params and tools that ratel.yaml does not declare, or of the wrong type. An eval does
   * not ask for it: its params also hold its earlier turns.
   */
  strict?: boolean;
  /**
   * When each live VM of the version is full: `start` (the default) starts one more VM, `queue`
   * starts none and refuses with `vm_busy`, so the caller starts the run later. Eval trials queue:
   * all trials of a version go to one VM.
   */
  whenVmFull?: "start" | "queue";
  /** What the run does in its VM. Absent: one container of the agent of the version. */
  program?: RunProgram;
};

/**
 * The work of a run that is not the container of an agent: a run of an MCP server
 * (`views/mcp-evals`). It has its own network and its own secrets, so no address of this
 * deployment and no secret of the project gets in. The rest is the same: the limits, the warm VMs,
 * the sweep and the usage.
 */
export type RunProgram = {
  /**
   * The key of the VMs that the run may share: a UUID of the version and of the network. Two runs
   * with another network never share a VM.
   */
  vmKey: string;
  network: StartVmRequest["network"];
  timeoutS: number;
  run(vm: VmSession, run: { id: string; timeoutS: number }): Promise<ContainerRun>;
};

export type StartRunResult =
  | { ok: true; run: SandboxRun }
  | { ok: false; reason: RefusalReason; message: string }
  | ({ ok: false; reason: "limit_reached" } & UsageRefusal);

type RefusalReason =
  | "not_found"
  | "not_ready"
  | "not_configured"
  | "missing_secrets"
  | "input_too_large"
  | "invalid"
  | "vm_busy";

/** At most this many runs work in a VM at the same time. A run that answered can give its place back. */
export const MAX_RUNS_PER_VM = 4;
/** A VM has at most this many containers: the ones that work, and the ones that only stop. */
export const MAX_CONTAINERS_PER_VM = 8;
/** The provider deletes a run VM after this time, if the sweep does not. */
export const VM_TTL_S = 2 * 60 * 60;
/** A VM takes no new run in the last part of its life: the longest run must end before its TTL. */
const VM_CLAIM_MAX_AGE_S = VM_TTL_S - 40 * 60;
/** A run that waits for a VM that starts reads the VM again after this time. */
const VM_WAIT_POLL_MS = 1000;
const VM_BUSY_MESSAGE = "The VM of the version runs as many runs as it can. Start the run later.";

const logger = getLogger("sandboxes/runs");

export async function startRun(
  versionId: string,
  input: unknown,
  options: StartRunOptions,
  deps: RunDeps,
): Promise<StartRunResult> {
  const { projectId, organizationId, requestedBy, params = {}, tools = {} } = options;
  const subject = { organizationId, projectId };
  const version = await deps.versions.get(projectId, versionId);
  if (!version) return refused("not_found", "There is no such version.");
  if (version.status !== "ready" || !version.imageRef) {
    return refused("not_ready", notReadyMessage(version.status));
  }
  if (!deps.provider) return refused("not_configured", NOT_CONFIGURED_REASON);
  const wrong = options.strict ? refusedChoice(version.config, params, tools) : null;
  if (wrong) return refused("invalid", wrong);

  const runId = randomUUID();
  const traceId = randomBytes(16).toString("hex");
  const request: RunRequest = storable(
    buildRunRequest(version.config, {
      runId,
      input,
      params,
      tools,
      fixtures: options.fixtures ?? [],
      traceId,
    }),
  );
  if (Buffer.byteLength(JSON.stringify(request)) > MAX_REQUEST_BYTES) {
    return refused("input_too_large", "The input, the params and the fixtures are too large.");
  }
  const { program } = options;
  const secrets = program
    ? { ok: true as const, values: {} }
    : await openSecretValues(
        { projectId, sandboxName: version.name },
        secretNamesOf(version.config),
        deps,
      );
  if (!secrets.ok) return secrets;

  const token = `rtl_run_${randomBytes(32).toString("base64url")}`;
  const timeoutS = Math.min(
    program?.timeoutS ?? version.config.run?.timeoutSeconds ?? DEFAULT_TIMEOUT_S,
    await deps.limits.limit(subject, "sandbox_run_seconds"),
  );
  const created = await deps.runs.create(
    {
      id: runId,
      projectId,
      versionId,
      request,
      tokenHash: hashApiKey(token),
      traceId,
      timeoutS,
      requestedBy,
      promptPins:
        options.promptPins && Object.keys(options.promptPins).length > 0
          ? options.promptPins
          : null,
    },
    async ({ active, today }) => {
      const concurrent = await deps.limits.check(subject, "sandbox_concurrent_instances", {
        current: active,
      });
      if (!concurrent.ok) return concurrent;
      return deps.limits.check(subject, "sandbox_runs_per_day", { current: today });
    },
  );
  if (!created.ok) {
    // The version was retired after the read above.
    if ("versionStatus" in created) {
      return refused("not_ready", notReadyMessage(created.versionStatus ?? "gone"));
    }
    return { reason: "limit_reached", ...created };
  }

  const now = deps.now();
  const claim: VmClaim = {
    projectId,
    versionId: program?.vmKey ?? versionId,
    runId,
    maxRuns: MAX_RUNS_PER_VM,
    maxContainers: MAX_CONTAINERS_PER_VM,
    startedAfter: new Date(now.getTime() - VM_CLAIM_MAX_AGE_S * 1000),
    now,
    whenFull: options.whenVmFull ?? "start",
  };
  const check = vmStartCheck(deps.limits, subject);
  const claimed = await deps.vms.claim(claim, check);
  if (!claimed.ok) {
    await deps.runs.discard(runId);
    if ("busy" in claimed) return refused("vm_busy", VM_BUSY_MESSAGE);
    return { reason: "limit_reached", ...claimed };
  }
  const { provider } = deps;
  const launch: Launch = {
    run: { ...created.run, vmId: claimed.vm.id },
    version,
    vm: claimed.vm,
    isNew: claimed.isNew,
    secrets: secrets.values,
    token,
    subject,
    claim,
    check,
    ...(program ? { program } : {}),
  };
  deps.background(() => executeRun(launch, provider, deps));
  return { ok: true, run: launch.run };
}

export async function getRun(
  projectId: string,
  runId: string,
  deps: Pick<RunDeps, "runs">,
): Promise<SandboxRun | null> {
  return deps.runs.get(projectId, runId);
}

/**
 * Records the usage of a run that started and ended, one time, with its VM seconds. The sweep
 * tries again after a failure.
 */
export async function recordUsage(
  run: RunTime,
  subject: UsageSubject,
  deps: Pick<RunDeps, "runs" | "limits" | "now">,
): Promise<void> {
  try {
    const seconds = runSeconds(run);
    await deps.limits.record(subject, { kind: "sandbox_run", reference: run.id, seconds });
    await deps.runs.markUsageRecorded(run.id, deps.now());
  } catch (error) {
    logger.error(
      { project_id: subject.projectId, run_id: run.id, err: error },
      "usage not recorded",
    );
  }
}

/** Deletes a run VM. A failure leaves it to the sweep, which finds it at the provider. */
export async function deleteVm(
  vm: Pick<RunVm, "id" | "projectId">,
  vmRef: string | null,
  deps: Pick<RunDeps, "vms" | "provider" | "now">,
): Promise<boolean> {
  try {
    const { provider } = deps;
    if (vmRef && provider) {
      await withFeatureSpan("sandboxes", "delete_vm", () => provider.deleteVm(vmRef), {
        attributes: { "project.id": vm.projectId, "sandbox.vm_id": vm.id },
      });
    }
    await deps.vms.markDeleted(vm.id, deps.now());
    return true;
  } catch (error) {
    logger.error({ project_id: vm.projectId, vm_id: vm.id, err: error }, "vm not deleted");
    return false;
  }
}

/**
 * Ends a run VM whose state is not known after a run: no new run gets it from now on. It is deleted
 * now, or by the sweep when the last other run on it ended: a run that got the place of this one
 * must not end with it. True when it is deleted.
 */
export async function retireVm(
  vm: Pick<RunVm, "id" | "projectId">,
  vmRef: string | null,
  runId: string,
  deps: Pick<RunDeps, "vms" | "provider" | "now">,
): Promise<boolean> {
  const inUse = await deps.vms.drain(vm, runId).catch((error: unknown) => {
    logger.error({ project_id: vm.projectId, vm_id: vm.id, err: error }, "vm not drained");
    return false;
  });
  return inUse ? false : deleteVm(vm, vmRef, deps);
}

/** Gives the unit of a VM start back: the provider did not start the VM. A failure is logged. */
async function markStartFailed(
  vm: Pick<RunVm, "id" | "projectId">,
  deps: Pick<RunDeps, "vms" | "now">,
): Promise<void> {
  await deps.vms.markStartFailed(vm.id, deps.now()).catch((error: unknown) => {
    logger.error({ project_id: vm.projectId, vm_id: vm.id, err: error }, "vm start not given back");
  });
}

/** What the VM seconds of a run come from. */
type RunTime = Pick<SandboxRun, "id" | "durationMs" | "startedAt" | "finishedAt">;

type Launch = {
  run: SandboxRun;
  version: SandboxVersion;
  vm: RunVm;
  isNew: boolean;
  secrets: Record<string, string>;
  token: string;
  subject: UsageSubject;
  /** The claim of the VM, to claim again when the VM that the run waited for did not start. */
  claim: VmClaim;
  check: ReturnType<typeof vmStartCheck>;
  program?: RunProgram;
};

/**
 * The VM that a run has now. A run that waited for a VM that did not start gets another one.
 * `used`: the VM is ready and the run went on with it.
 */
type HeldVm = { vm: RunVm; vmRef: string | null; used: boolean };

/** A VM of the run was not started: a limit refused the start. */
class VmStartRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VmStartRefused";
  }
}

/**
 * The long part of a run: the VM (a new one when the claim made it, else the VM of the claim, when
 * it is ready), a new container, the request and the answer. A provider failure deletes the VM and
 * ends the run `infra_error`, with the code `provider_refused` when the provider refused the account
 * (401, 402, 403), or `not_started` when a later try can work. It never throws.
 */
async function executeRun(launch: Launch, provider: SandboxProvider, deps: RunDeps): Promise<void> {
  const { run, subject } = launch;
  const attributes = { "project.id": run.projectId, "sandbox.run_id": run.id };
  const held: HeldVm = { vm: launch.vm, vmRef: launch.vm.vmRef, used: false };
  try {
    const vmRef = await readyVm(launch, held, provider, deps);
    held.used = true;
    const startedAt = deps.now();
    const status = await deps.runs.markStarted(run.id, vmRef, startedAt);
    if (status !== "running") return;
    const ran = await withFeatureSpan(
      "sandboxes",
      "run_container",
      () => runIn(launch, vmRef, provider, deps),
      { attributes },
    );
    const finishedAt = deps.now();
    if (await deps.runs.finish(run.id, outcomeOf(ran), finishedAt)) {
      const time = { id: run.id, durationMs: ran.durationMs, startedAt, finishedAt };
      await recordUsage(time, subject, deps);
    }
    logger.info(
      { ...logged(run), outcome: ran.answer.ok ? "completed" : ran.answer.error.code },
      "sandbox run finished",
    );
    // A container or a file that stays could reach the next run.
    if (!ran.cleaned) await retireVm(held.vm, vmRef, run.id, deps);
  } catch (error) {
    const refusal = refusalLogFields(error);
    if (refusal) logger.warn({ ...logged(run), ...refusal }, "sandbox service refused the run");
    else logger.error({ ...logged(run), err: error }, "sandbox run broke");
    // A run that failed before it used the VM leaves it to the run that starts it.
    if (held.used) await retireVm(held.vm, held.vmRef, run.id, deps);
    const errorCode = errorCodeOf(error, held.used);
    await deps.runs
      .finish(run.id, { status: "infra_error", errorCode, message: infraReason(error) }, deps.now())
      .catch((failure: unknown) => logger.error({ ...logged(run), err: failure }, "run not ended"));
  } finally {
    await deps.vms
      .touch(held.vm.id, deps.now())
      .catch((failure: unknown) => logger.warn({ ...logged(run), err: failure }, "vm not touched"));
  }
}

/**
 * `not_started` only when the agent did not start for sure, and the same run can work later: no VM
 * came, or the VM failed before the container. A VM that the service refused to make does not come
 * later either. A refusal after that means that the VM is gone, and the next run gets another one.
 */
function errorCodeOf(error: unknown, vmReady: boolean): string {
  if (accountRefusedReason(error)) return "provider_refused";
  const canWork = vmReady
    ? failedBeforeContainer(error)
    : !(error instanceof ProviderRefused && vmNotCreated(error));
  return canWork ? NOT_STARTED : "infra_error";
}

/**
 * The reference of the VM of the run when it is ready. A new VM of the claim starts here. A VM
 * that another run starts is waited for. When that start fails, the run claims one time again: the
 * runs that waited go to one new VM (the first claim starts it, the next ones wait for it), not to
 * one VM each.
 */
async function readyVm(
  launch: Launch,
  held: HeldVm,
  provider: SandboxProvider,
  deps: RunDeps,
): Promise<string> {
  if (launch.isNew) {
    held.vmRef = await startVmInSpan(launch, held.vm, provider, deps);
    return held.vmRef;
  }
  if (held.vmRef) return held.vmRef;
  const waited = await waitForVm(held.vm.id, deps);
  if (waited) {
    held.vmRef = waited;
    return waited;
  }
  // The sweep may have ended a run that waited long: such a run takes no new VM.
  const current = await deps.runs.get(launch.run.projectId, launch.run.id);
  if (current?.status !== "queued") throw new Error("the run ended while it waited for its VM");
  const again = await deps.vms.claim(
    { ...launch.claim, now: deps.now(), whenFull: "start" },
    launch.check,
  );
  if (!again.ok) {
    throw new VmStartRefused("busy" in again ? VM_BUSY_MESSAGE : again.message);
  }
  held.vm = again.vm;
  held.vmRef = again.vm.vmRef;
  if (again.isNew) held.vmRef = await startVmInSpan(launch, again.vm, provider, deps);
  else if (!held.vmRef) held.vmRef = await waitForVm(again.vm.id, deps);
  if (!held.vmRef) throw new Error("the VM of the run did not start");
  return held.vmRef;
}

/**
 * The reference of a VM when it is ready; null when its start failed, or did not end in the time
 * of a start.
 */
async function waitForVm(vmId: string, deps: RunDeps): Promise<string | null> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (let waited = 0; waited <= VM_START_TIMEOUT_MS; waited += VM_WAIT_POLL_MS) {
    const vm = await deps.vms.get(vmId);
    if (!vm || vm.state === "deleted" || vm.state === "draining") return null;
    if (vm.state === "ready" && vm.vmRef) return vm.vmRef;
    await sleep(VM_WAIT_POLL_MS);
  }
  return null;
}

function startVmInSpan(
  launch: Launch,
  vm: RunVm,
  provider: SandboxProvider,
  deps: RunDeps,
): Promise<string> {
  const attributes = { "project.id": launch.run.projectId, "sandbox.run_id": launch.run.id };
  return withFeatureSpan("sandboxes", "start_vm", () => startVm(launch, vm, provider, deps), {
    attributes,
  });
}

/**
 * Starts a VM of a claim from the snapshot of the version, and counts its start. A start that the
 * service refused before it made a VM gives its unit of the budgets back (`vmNotCreated`).
 */
async function startVm(
  launch: Launch,
  vm: RunVm,
  provider: SandboxProvider,
  deps: RunDeps,
): Promise<string> {
  const { run, version, subject } = launch;
  let vmRef: string | null = null;
  try {
    ({ vmRef } = await startVmSession(provider, {
      projectId: run.projectId,
      purpose: "run",
      fromSnapshot: version.imageRef ?? "",
      ttlS: VM_TTL_S,
      labels: {
        "ratel-project": run.projectId,
        "ratel-version": run.versionId,
        "ratel-purpose": "run",
        "ratel-vm": vm.id,
      },
      // The runs go through `exec` and curl in the VM, so no caller reaches the VM.
      network: launch.program?.network ?? agentVmNetwork(version.config, deps.callbackUrl()),
      keepSnapshots: false,
    }));
    await deps.vms.markReady(vm.id, vmRef, deps.now());
  } catch (error) {
    if (vmRef) await deleteVm(vm, vmRef, deps);
    else if (vmNotCreated(error)) await markStartFailed(vm, deps);
    else await deleteVm(vm, null, deps);
    throw error;
  }
  await recordVmStart(deps.limits, subject, vm.id, "run");
  return vmRef;
}

/** The run in a new container. The run token is only the trace key of the agent. */
function runIn(
  launch: Launch,
  vmRef: string,
  provider: SandboxProvider,
  deps: RunDeps,
): Promise<ContainerRun> {
  const { run, version, token, program } = launch;
  if (program) {
    return program.run(attachVmSession(provider, vmRef), { id: run.id, timeoutS: run.timeoutS });
  }
  return runContainer(attachVmSession(provider, vmRef), {
    name: `run-${run.id}`,
    filePrefix: `/tmp/ratel-run-${run.id}-`,
    config: version.config,
    tag: imageTag(version.id),
    secrets: launch.secrets,
    env: {
      RATEL_API_KEY: token,
      RATEL_BASE_URL: `${deps.callbackUrl().replace(/\/+$/, "")}/api/v1`,
    },
    hidden: [token],
    request: run.request,
    timeoutS: run.timeoutS,
    onAnswer: async (memoryReport) => {
      // At most MAX_RUNS_PER_VM containers work after this one, and each can take its peak.
      if (fitsInVm(MAX_RUNS_PER_VM, memoryReport)) {
        await deps.runs.markAnswered(run.id, deps.now());
      } else {
        logger.info({ ...logged(run), memory: memoryReport }, "run holds its place");
      }
    },
  });
}

/** The time of the container when it is known, else the time from the start to the end. */
function runSeconds({ durationMs, startedAt, finishedAt }: RunTime): number {
  const ms = durationMs ?? (finishedAt?.getTime() ?? 0) - (startedAt?.getTime() ?? 0);
  return Math.max(0, Math.ceil(ms / 1000));
}

function outcomeOf({ answer, logs, durationMs, notRun }: ContainerRun): RunOutcome {
  if (answer.ok) return { status: "completed", response: answer.response, logs, durationMs };
  const { code, message } = answer.error;
  const status = notRun ? "infra_error" : code === "timeout" ? "timed_out" : "failed";
  return { status, errorCode: code, message, logs, durationMs };
}

/** The reason of an infrastructure failure for the developer. It never names the provider. */
function infraReason(error: unknown): string {
  if (error instanceof ProviderRateLimited) {
    const wait = error.retryAfterS === null ? "a minute" : `${Math.ceil(error.retryAfterS)} s`;
    return `The sandbox service has too many requests now. Run again in ${wait}.`;
  }
  if (error instanceof ProviderAtCapacity) {
    return "Sandboxes run as many machines as they can now. Run again in a few minutes.";
  }
  if (error instanceof ProviderUnavailable) {
    return "The sandbox service did not answer. Run again later.";
  }
  if (error instanceof VmStartRefused) return error.message;
  return accountRefusedReason(error) ?? "The sandbox did not work. Run again.";
}

function logged(run: Pick<SandboxRun, "id" | "projectId">) {
  return { project_id: run.projectId, run_id: run.id };
}

/** Why a version that is not ready does not run, for the developer. */
function notReadyMessage(status: string): string {
  if (status === "retired") {
    return "The version is retired: its image was deleted, as only the newest versions of a sandbox keep theirs. Run a newer version, or push this code again.";
  }
  return `The version is ${status}. Run a version that is ready.`;
}

function refused(reason: RefusalReason, message: string) {
  return { ok: false as const, reason, message };
}
