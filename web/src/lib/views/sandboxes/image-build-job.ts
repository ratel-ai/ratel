import { createHash, type Hash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { BundleStore } from "@/lib/contracts/bundle-store";
import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import type { UsageLimitsPort } from "@/lib/contracts/usage-limits";
import { hashApiKey } from "@/lib/platform/api-keys";
import { getLogger } from "@/lib/platform/logger";
import { shellQuote } from "./container-run";
import { durationText, slowestStep } from "./domain/build-steps";
import { secretNamesOf } from "./domain/config";
import { redact, type SmokeResult } from "./domain/contract";
import { buildTargetOf, GATEWAY_BASE, GATEWAY_IMAGE, isServerName } from "./domain/server-image";
import { snapshotName } from "./domain/snapshot-name";
import { bundleKey, type SandboxVersion } from "./domain/version";
import type { BuildOutcome, BuildStore } from "./ports/build-store";
import {
  accountRefusedReason,
  BuildFailed,
  type ExecResult,
  ProviderAtCapacity,
  ProviderRateLimited,
  ProviderUnavailable,
  refusalLogFields,
  type SandboxProvider,
  type StartVmRequest,
  vmNotCreated,
} from "./ports/sandbox-provider";
import type { SecretStore } from "./ports/secret-store";
import type { VmStore } from "./ports/vm-store";
import { openSecretValues, type SecretValuesDeps } from "./secret-values";
import { runSmokeCheck } from "./smoke-check";
import { agentVmNetwork, startVmSession, type VmSession } from "./vm-session";
import { recordVmStart, vmStartCheck } from "./vm-starts";

/**
 * The `sandbox_image_build` job: one pushed image becomes a ready version. A prepare VM, which
 * gets no secret, loads the image and is saved as the snapshot of the version. A smoke VM starts
 * from that snapshot with the policy of a run VM, gets the secrets and runs the smoke check. The
 * version is ready only after the check passes; else the snapshot is deleted.
 */
export type ImageBuildDeps = SecretValuesDeps & {
  secrets: Pick<SecretStore, "readSealed" | "list">;
  builds: BuildStore;
  bundles: BundleStore;
  provider: SandboxProvider | null;
  /** The id of this deployment: the name of each snapshot carries it (`domain/snapshot-name.ts`). */
  deploymentId: string;
  /** The count of the prepare and smoke VM starts, with the starts of the run VMs. */
  vms: Pick<VmStore, "claimStart" | "markDeleted" | "markStartFailed">;
  limits: UsageLimitsPort;
  organizationIdOf: (projectId: string) => Promise<string | null>;
  /** The address at which a container reaches this deployment. */
  callbackUrl: () => string;
  enabled: (projectId: string) => Promise<boolean>;
  now: () => Date;
  /** Calls `beat` again and again until the returned function is called. */
  every: (ms: number, beat: () => void) => () => void;
  /** The limit of one build. `BUILD_DEADLINE_MS` by default. */
  deadlineMs?: number;
};

export const HEARTBEAT_MS = 30_000;
/** With no heartbeat for this time the process of a build is gone. */
export const BUILD_STOPPED_MS = 5 * 60_000;
/** A little more than the provider's own limits: a call that never answers must not hold the lane. */
export const BUILD_DEADLINE_MS = 40 * 60_000;
export const NOT_CONFIGURED_REASON = "Sandboxes are not configured on this deployment.";
export const OFF_REASON = "Sandboxes are off for this project.";
export const STOPPED_REASON = "The build was interrupted. Push again.";
export const TOO_LONG_REASON = "The build took too long. Push again.";
/** The limit of a build of the source (`ratel_build`, decision source-build-limits). */
export const SOURCE_BUILD_DEADLINE_MS = 20 * 60_000;
/**
 * The same failure for a build of the source (`ratel_build`), where no push applies. The reason of a
 * version starts with it, and can name the slowest step after it.
 */
export const SOURCE_TOO_LONG_REASON = "The build passed its limit of 20 minutes.";
/** `docker build` ends this long before the limit of the build, so that its output can be read. */
const READ_OUTPUT_MS = 30_000;
const SERVICE_REASON = "The build service did not work. Push again.";
/** The end of the log is the part that explains a failure. */
const MAX_LOG_CHARS = 64_000;
/** The end of a failed step's output that goes in the reason. */
const MAX_REASON_OUTPUT_CHARS = 2_000;
const IMAGE_PATH = "/home/user/image.tar";
const SOURCE_PATH = "/home/user/source.tar.gz";
const SOURCE_DIR = "/home/user/source";
const STEP_TIMEOUT_S = 600;
/** A VM of a build lives a little longer than the deadline of its build, if the job does not delete it. */
const VM_GRACE_S = 300;

const payloadSchema = z.object({ versionId: z.uuid() });
const logger = getLogger("sandboxes/image-build");

/** One build: its version, its services and its log. */
type Build = {
  version: SandboxVersion;
  provider: SandboxProvider;
  deps: ImageBuildDeps;
  deadlineMs: number;
  /** The time of the deadline, as `Date.now()`. */
  endsAt: number;
  log: (text: string) => void;
  /** The output of a build step with each known secret replaced. */
  hide: (output: string) => string;
  /** The reason of a build that is too long, when more is known than the limit. */
  onTooLong: (reason: string) => void;
  onSmoke: (result: SmokeResult) => void;
  /** True after the build failed at its deadline: a step that ends later stops. */
  abandoned: () => boolean;
};

export async function runImageBuild(
  projectId: string,
  payload: unknown,
  deps: ImageBuildDeps,
): Promise<{ status: string }> {
  const { versionId } = payloadSchema.parse(payload);
  const enabled = await deps.enabled(projectId);
  if (!enabled || !deps.provider) {
    const reason = enabled ? NOT_CONFIGURED_REASON : OFF_REASON;
    await deps.builds.leaveUnbuilt(projectId, versionId, reason);
    return { status: "unbuilt" };
  }
  const version = await deps.builds.claim(projectId, versionId, deps.now());
  if (!version) return { status: "skipped" };

  const { provider } = deps;
  const stop = deps.every(HEARTBEAT_MS, () => {
    deps.builds.heartbeat(versionId, deps.now()).catch((error: unknown) => {
      logger.warn({ version_id: versionId, err: error }, "build heartbeat failed");
    });
  });
  try {
    const outcome = await build(version, provider, deps);
    // Ready or failed, the version is never built again: its bundle goes after the finish.
    const dropBundle = () => deleteBundle(deps.bundles, version);
    // A version that is not ready keeps no snapshot.
    const dropUnkept = async () => {
      if (outcome.status === "ready") await dropSnapshot(provider, outcome.imageRef, versionId);
    };
    const finished = await deps.builds
      .finish(versionId, outcome, deps.now())
      .catch(async (error: unknown) => {
        await dropUnkept();
        throw error;
      });
    await dropBundle();
    if (!finished) {
      // Another process ended the version first, e.g. the reaper after a lost heartbeat.
      await dropUnkept();
      logger.warn(
        { project_id: projectId, version_id: versionId, outcome: outcome.status },
        "sandbox build ended after its version was no longer preparing",
      );
      return { status: "stopped" };
    }
    logger.info(
      { project_id: projectId, version_id: versionId, outcome: outcome.status },
      "sandbox build finished",
    );
    return { status: outcome.status };
  } finally {
    stop();
  }
}

/** Deletes the bundle of an ended version. A failure is logged: the build keeps its outcome. */
async function deleteBundle(bundles: BundleStore, version: SandboxVersion): Promise<void> {
  if (!bundles.delete) return;
  try {
    await bundles.delete(bundleKey(version));
  } catch (error) {
    logger.warn(
      { project_id: version.projectId, version_id: version.id, err: error },
      "sandbox bundle not deleted",
    );
  }
}

async function build(
  version: SandboxVersion,
  provider: SandboxProvider,
  deps: ImageBuildDeps,
): Promise<BuildOutcome> {
  const { id, projectId } = version;
  const deadlineMs =
    version.source === "ratel_build"
      ? Math.min(deps.deadlineMs ?? SOURCE_BUILD_DEADLINE_MS, SOURCE_BUILD_DEADLINE_MS)
      : (deps.deadlineMs ?? BUILD_DEADLINE_MS);
  const log = createLog();
  // The smoke result, also when the build fails after it.
  const seen: { smoke: SmokeResult | null; abandoned: boolean; tooLong: string } = {
    smoke: null,
    abandoned: false,
    tooLong: tooLong(version),
  };
  try {
    const secrets = await openSecretValues(
      { projectId, sandboxName: version.name },
      secretNamesOf(version.config),
      deps,
    );
    if (!secrets.ok) throw new BuildFailed(secrets.message);
    const hidden = [...Object.values(secrets.values), ...(await profileSecrets(version, deps))];
    const current: Build = {
      version,
      provider,
      deps,
      deadlineMs,
      endsAt: Date.now() + deadlineMs,
      log: log.add,
      hide: (output) => redact(output, hidden),
      onTooLong: (reason) => {
        seen.tooLong = reason;
      },
      onSmoke: (result) => {
        seen.smoke = result;
      },
      abandoned: () => seen.abandoned,
    };
    const work = withFeatureSpan(
      "sandboxes",
      "build_image",
      () => prepareAndCheck(current, secrets.values),
      { attributes: { "project.id": projectId, "sandbox.version_id": id } },
    );
    const imageRef = await within(deadlineMs, work, () => seen.tooLong).catch((error: unknown) => {
      seen.abandoned = true;
      throw error;
    });
    if (!seen.smoke?.ok) throw new Error("a ready version has no passed smoke check");
    return { status: "ready", imageRef, smoke: seen.smoke, log: log.text() };
  } catch (error) {
    const reason = reasonOf(error);
    const refusal = refusalLogFields(error);
    if (refusal) {
      logger.warn(
        { project_id: projectId, version_id: id, ...refusal },
        "sandbox service refused the build",
      );
    } else if (!reason) {
      logger.error({ project_id: projectId, version_id: id, err: error }, "sandbox build broke");
    }
    return {
      status: "failed",
      reason: reason ?? SERVICE_REASON,
      smoke: seen.smoke,
      log: log.text(),
    };
  }
}

/**
 * The secrets of the eval profile of an MCP server: the config of its version names none. No secret
 * goes in the prepare VM. They are read only to hide a value that the source itself holds.
 */
async function profileSecrets(
  { projectId, name }: SandboxVersion,
  deps: ImageBuildDeps,
): Promise<string[]> {
  if (!isServerName(name)) return [];
  const opened = await Promise.all(
    (await deps.secrets.list(projectId, name)).map((secret) =>
      // One by one: a secret that does not open must not leave the others in the output.
      openSecretValues({ projectId, sandboxName: name }, [secret.name], deps),
    ),
  );
  const refused = opened.filter(({ ok }) => !ok).length;
  if (refused > 0) {
    logger.warn({ project_id: projectId, refused }, "secrets of a server not opened");
  }
  return opened.flatMap((secret) => (secret.ok ? Object.values(secret.values) : []));
}

/**
 * Saves the snapshot of the version from a prepare VM that gets no secret, then runs the smoke
 * check in a smoke VM that starts from the snapshot. The snapshot is the image reference. A failure
 * after the save deletes the snapshot.
 */
async function prepareAndCheck(current: Build, secrets: Record<string, string>): Promise<string> {
  const snapshotRef = await prepare(current);
  try {
    if (current.abandoned()) throw new BuildFailed(tooLong(current.version));
    if (isServerName(current.version.name)) {
      // An MCP server has no `POST /ratel/run`. Its check is a run with its eval profile.
      current.onSmoke({ ok: true, output: null, durationMs: 0, logs: "" });
      return snapshotRef;
    }
    const smoke = await smokeCheck(current, snapshotRef, secrets);
    current.onSmoke(smoke);
    if (!smoke.ok) throw new BuildFailed(smoke.error.message);
    if (current.abandoned()) throw new BuildFailed(tooLong(current.version));
    return snapshotRef;
  } catch (error) {
    await dropSnapshot(current.provider, snapshotRef, current.version.id);
    throw error;
  }
}

/**
 * Loads the pushed image tarball into a new prepare VM, or builds the image from the source
 * (`ratel_build`), tags it, removes the tarball and saves the VM as a snapshot. The VM gets no secret. Its start counts as a VM start of the project. It is
 * deleted at the end, also after a failure.
 */
async function prepare(current: Build): Promise<string> {
  const { version, deps, log } = current;
  const vm = await startCountedVm(current, {
    purpose: "prepare",
    buildsSource: version.source === "ratel_build",
    // Inbound is open: a large file goes through an upload URL, and that URL does not work on a
    // VM with inbound closed. Outbound is open: the upload URL goes through a tunnel that the
    // `allow` and `deny` modes block.
    network: { inbound: "open", outbound: { mode: "open" } },
    keepSnapshots: true,
  });
  try {
    if (version.source === "ratel_build") {
      await buildFromSource(current, vm);
    } else {
      await loadPushedImage(current, vm);
    }
    if (isServerName(version.name)) {
      const pull = `docker pull --quiet ${GATEWAY_BASE} && docker tag ${GATEWAY_BASE} ${GATEWAY_IMAGE}`;
      await step(current, vm, "adding the gateway", pull);
    }
    log("> saving the image\n");
    const { snapshotRef } = await vm.saveSnapshot(snapshotName(deps.deploymentId, version.id));
    return snapshotRef;
  } finally {
    await vm.end();
  }
}

/** Loads the pushed image tarball (`docker save`) and tags it. */
async function loadPushedImage(current: Build, vm: VmSession): Promise<void> {
  const { version, deps, log } = current;
  log("> writing the image\n");
  const body = await deps.bundles.open(bundleKey(version));
  if (!body) throw new BuildFailed("The image tarball is not there. Push again.");
  const hash = createHash("sha256");
  await vm.writeFile({
    path: IMAGE_PATH,
    body: hashing(body, hash),
    size: version.bundle.bytes,
  });
  if (hash.digest("hex") !== version.bundle.sha256) {
    throw new BuildFailed("checking the image failed: it is not the pushed tarball. Push again.");
  }
  const loaded = await step(current, vm, "loading the image", `docker load -i ${IMAGE_PATH}`);
  const image = /^Loaded image(?: ID)?: (\S+)$/m.exec(loaded)?.[1];
  if (!image) throw new BuildFailed("loading the image failed: the tarball holds no image.");
  const id = await step(
    current,
    vm,
    "reading the image id",
    `docker image inspect --format '{{.Id}}' ${shellQuote(image)}`,
  );
  logImageId(id.trim(), version, log);
  const tag = imageTag(version.id);
  // `./`: Docker reads a context such as `github.com/a/b` as a repository to download.
  await step(
    current,
    vm,
    "tagging the image",
    `docker tag ${shellQuote(image)} ${tag} && rm -f ${IMAGE_PATH}`,
  );
}

/**
 * `Build on Ratel`: unpacks the tarball of the repository at the commit (GitHub's, one leading
 * folder) and runs `docker build` with the Dockerfile and the context of the version's config,
 * which are paths from the root of the repository. Ratel downloaded the tarball: no GitHub token
 * goes into the VM. The build gets no secret and no build secret.
 */
async function buildFromSource(current: Build, vm: VmSession): Promise<void> {
  const { version, deps, log } = current;
  const image = version.config.image;
  const dockerfile =
    image && "dockerfile" in image ? (image.dockerfile ?? "Dockerfile") : "Dockerfile";
  const context = image && "context" in image ? (image.context ?? ".") : ".";
  const target = buildTargetOf(version.config);
  log("> writing the source\n");
  const body = await deps.bundles.open(bundleKey(version));
  if (!body) throw new BuildFailed("The source tarball is not there. Build again.");
  const hash = createHash("sha256");
  await vm.writeFile({ path: SOURCE_PATH, body: hashing(body, hash), size: version.bundle.bytes });
  if (hash.digest("hex") !== version.bundle.sha256) {
    throw new BuildFailed("checking the source failed: it is not the downloaded tarball.");
  }
  await step(
    current,
    vm,
    "unpacking the source",
    `mkdir -p ${SOURCE_DIR} && tar -xzf ${SOURCE_PATH} -C ${SOURCE_DIR} --strip-components=1 && rm -f ${SOURCE_PATH}`,
  );
  await dockerBuild(
    current,
    vm,
    `cd ${SOURCE_DIR} && docker build -f ${shellQuote(dockerfile)}${target === null ? "" : ` --target ${shellQuote(target)}`} -t ${imageTag(version.id)} ${shellQuote(`./${context}`)}`,
  );
  await step(current, vm, "removing the source", `rm -rf ${SOURCE_DIR}`);
}

/**
 * Runs `docker build` until a little before the limit of the build, so that a build that is too
 * long keeps its output. Its reason names the step that took the most time.
 */
async function dockerBuild(current: Build, vm: VmSession, command: string): Promise<void> {
  const { version, endsAt, log, hide, onTooLong } = current;
  const label = "building the image";
  log(`> ${label}\n`);
  const startedAt = Date.now();
  const timeoutS = Math.max(1, Math.ceil((endsAt - startedAt - READ_OUTPUT_MS) / 1000));
  const result = await vm.exec({ command, timeoutS });
  const elapsedS = (Date.now() - startedAt) / 1000;
  // Before each cut: a part of a secret is no value that `hide` knows.
  const output = hide(`${result.stdout}${result.stderr}`);
  log(output);
  if (!result.timedOut) {
    checkStep(label, result, output);
    return;
  }
  const slow = slowestStep(output, elapsedS);
  const reason = slow
    ? `${tooLong(version)}\nSlowest step: ${slow.name} (${[
        ...(slow.seconds === null ? [] : [durationText(slow.seconds)]),
        ...(slow.ended ? [] : ["not finished"]),
      ].join(", ")})`
    : tooLong(version);
  log(`\n> ${reason}\n`);
  onTooLong(reason);
  throw new BuildFailed(reason);
}

/**
 * Runs the smoke check in a new smoke VM from the snapshot, with the policy of a run VM: inbound
 * closed, outbound to the allow-list only, and the secrets in the env file of the container only.
 * Its start counts as a VM start of the project. The VM is deleted at the end, also after a
 * failure: it got the secrets, so it never becomes a snapshot.
 */
async function smokeCheck(
  current: Build,
  snapshotRef: string,
  secrets: Record<string, string>,
): Promise<SmokeResult> {
  const { version, deps, log } = current;
  log("> starting the smoke VM from the snapshot\n");
  const vm = await startCountedVm(current, {
    purpose: "smoke",
    fromSnapshot: snapshotRef,
    network: agentVmNetwork(version.config, deps.callbackUrl()),
    keepSnapshots: false,
  });
  // The token of the check's simulated tool calls: valid while the version prepares, removed after.
  const token = `rtl_run_${randomBytes(32).toString("base64url")}`;
  try {
    await deps.builds.setSmokeToken(version.id, hashApiKey(token));
    return await runSmokeCheck(vm, {
      versionId: version.id,
      config: version.config,
      tag: imageTag(version.id),
      secrets,
      run: {
        id: version.id,
        token,
        ratelApiUrl: `${deps.callbackUrl().replace(/\/+$/, "")}/api/v1`,
      },
      log,
    });
  } finally {
    await deps.builds.setSmokeToken(version.id, null);
    await vm.end();
  }
}

/**
 * Starts a VM of the build as a counted VM start of the project (`vm-starts.ts`). The start takes
 * a unit of the daily budget before the provider gets a call: a refusal fails the build with the
 * name of the limit. The usage records the start only when the VM started. `end` deletes the VM
 * and marks its row deleted; the row still counts in the budget of today. A start that the
 * service refused before it made a VM gives its unit back. The row stays `starting` with no reference until then,
 * so no run claims the VM.
 */
async function startCountedVm(
  { version, provider, deps, deadlineMs }: Build,
  request: Pick<
    StartVmRequest,
    "purpose" | "buildsSource" | "fromSnapshot" | "network" | "keepSnapshots"
  >,
): Promise<VmSession & { end: () => Promise<void> }> {
  const { projectId } = version;
  const { purpose } = request;
  const organizationId = await deps.organizationIdOf(projectId);
  if (!organizationId) throw new Error("the project has no organization");
  const subject = { organizationId, projectId };
  const claimed = await deps.vms.claimStart(
    { projectId, versionId: version.id, now: deps.now() },
    vmStartCheck(deps.limits, subject),
  );
  if (!claimed.ok) throw new BuildFailed(claimed.message);
  const row = claimed.vm;
  const markDeleted = () =>
    deps.vms.markDeleted(row.id, deps.now()).catch((error: unknown) => {
      logger.warn({ version_id: version.id, vm_id: row.id, purpose, err: error }, "vm not marked");
    });
  let vm: VmSession;
  try {
    vm = await startVmSession(provider, {
      ...request,
      projectId,
      ttlS: Math.ceil(deadlineMs / 1000) + VM_GRACE_S,
      labels: {
        "ratel-project": projectId,
        "ratel-version": version.id,
        "ratel-purpose": purpose,
        "ratel-vm": row.id,
      },
    });
  } catch (error) {
    // A start that the service refused before it made a VM gives its unit of the budgets back.
    if (!vmNotCreated(error)) await markDeleted();
    else {
      await deps.vms.markStartFailed(row.id, deps.now()).catch((failure: unknown) => {
        logger.warn(
          { version_id: version.id, vm_id: row.id, purpose, err: failure },
          "vm not marked",
        );
      });
    }
    throw error;
  }
  await recordVmStart(deps.limits, subject, row.id, purpose);
  const end = async () => {
    await vm.delete().catch((error: unknown) => {
      // The TTL of the VM still ends it.
      logger.warn({ version_id: version.id, purpose, err: error }, "vm not deleted");
    });
    await markDeleted();
  };
  return Object.assign(vm, { end });
}

/** Deletes the snapshot of a version that is not ready. A failure is logged. */
async function dropSnapshot(provider: SandboxProvider, snapshotRef: string, versionId: string) {
  await provider.deleteSnapshot(snapshotRef).catch((error: unknown) => {
    logger.error({ version_id: versionId, err: error }, "snapshot not deleted");
  });
}

/**
 * Docker reports the id of the loaded image. With the containerd image store the id of a pushed
 * image can be the digest of its index, not of its config, so another id does not fail the build:
 * the log keeps both.
 */
function logImageId(id: string, version: SandboxVersion, log: (text: string) => void) {
  const pushed = version.image?.digest;
  if (!pushed || id === pushed) return;
  log(`> the loaded image id is ${id}; the push named ${pushed}\n`);
}

/** The reason of a failure for the developer, or null when it is not known. */
function reasonOf(error: unknown): string | null {
  if (error instanceof BuildFailed) return error.message;
  if (error instanceof ProviderRateLimited) {
    const wait = error.retryAfterS === null ? "a minute" : `${Math.ceil(error.retryAfterS)} s`;
    return `The sandbox service has too many requests now. Push again in ${wait}.`;
  }
  if (error instanceof ProviderAtCapacity) {
    return "Sandboxes run as many machines as they can now. Push again in a few minutes.";
  }
  if (error instanceof ProviderUnavailable) {
    return "The sandbox service did not answer. Push again later.";
  }
  return accountRefusedReason(error);
}

/** Runs one step of a build and logs its output. A failed step fails the build with its output. */
async function step(
  { log, hide }: Build,
  vm: VmSession,
  label: string,
  command: string,
): Promise<string> {
  log(`> ${label}\n`);
  const result = await vm.exec({ command, timeoutS: STEP_TIMEOUT_S });
  const output = `${result.stdout}${result.stderr}`;
  const shown = hide(output);
  log(shown);
  checkStep(label, result, shown);
  return output;
}

/** Fails the build when the command of a step did not end well. */
function checkStep(label: string, result: ExecResult, output: string): void {
  if (result.exitCode === 0) return;
  const why = result.timedOut ? "took too long" : `failed with exit code ${result.exitCode}`;
  throw new BuildFailed(`${label} ${why}.\n${output.slice(-MAX_REASON_OUTPUT_CHARS)}`.trimEnd());
}

/** The reason of a build past its deadline: a source build is built again, not pushed. */
function tooLong(version: SandboxVersion): string {
  return version.source === "ratel_build" ? SOURCE_TOO_LONG_REASON : TOO_LONG_REASON;
}

/** The Docker tag of the image of a version in its VM. */
export function imageTag(versionId: string): string {
  return `ratel-agent:${versionId}`;
}

async function within<T>(ms: number, work: Promise<T>, reason: () => string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BuildFailed(reason())), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function* hashing(body: AsyncIterable<Uint8Array>, hash: Hash) {
  for await (const chunk of body) {
    hash.update(chunk);
    yield chunk;
  }
}

function createLog() {
  let text = "";
  let cut = false;
  return {
    add(piece: string) {
      text += piece;
      if (text.length > MAX_LOG_CHARS * 2) {
        text = text.slice(-MAX_LOG_CHARS);
        cut = true;
      }
    },
    text() {
      const short = text.length <= MAX_LOG_CHARS && !cut;
      const tail = short ? text : `[the start of the log is cut]\n${text.slice(-MAX_LOG_CHARS)}`;
      // Postgres text has no NUL.
      return tail.replaceAll("\0", "");
    },
  };
}
