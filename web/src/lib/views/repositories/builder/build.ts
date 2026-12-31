import type {
  SandboxBuildRequest,
  SandboxBuildResult,
  SandboxBuildVm,
} from "@/lib/contracts/sandbox-builder";
import { getLogger } from "@/lib/platform/logger";
import { buildOriginOf } from "@/lib/views/sandboxes/domain/origin";
import { InProcessPushError } from "@/lib/views/sandboxes/push-api";
import { createRecordingRedactor } from "../simulators/domain/redact";
import type { BuildJobDeps, SandboxBuild } from "./build-ports";
import { BUILD_LIMITS, type BuildReason, MAX_REPLAY_CASES, reasonOfBuilder } from "./domain/state";
import { keptToolNotes } from "./domain/tool-notes";

export type BuildJobPayload = { buildId: string };

/** The model-call feature of the builder's spend, in the model-call lines and the spend monitor. */
export const BUILD_FEATURE = "repositories_build";

/** The reason a version of a failed build carries. */
export const WITHDRAWN =
  "The build of the simulated sandbox did not end well: Ratel keeps the last good version.";

/** The end of the builder's log a build keeps. */
const MAX_LOG_CHARS = 256 * 1024;
/** A VM of the build ends by itself this long after the build's time limit at the latest. */
const TTL_SLACK_S = 30 * 60;
/**
 * The builder must return this long after the build's time limit at the latest. Else the core
 * ends the build `timed_out` and ends the loan. It is less than the drain step's slack.
 */
const RETURN_SLACK_MS = 5 * 60_000;
/** Where a builder may write a file in its VM: under `/home/user` or `/tmp`, with no `..`. */
const WRITABLE_PATH = /^\/(?:home\/user|tmp)\/(?!.*(?:^|\/)\.\.(?:\/|$)).+$/;
/** The longest sandbox name of a `ratel.yaml`. */
const SANDBOX_NAME_MAX = 63;

const logger = getLogger("repositories/builder");

/**
 * The job `repository_sandbox_build`, its first phase: it takes a `queued` build and asks the
 * edition's builder (`SandboxBuilderPort`) to build it, with the agent's facts and up to 20 real
 * traces, within 5 USD and 25 minutes. The core lends the build the repository at the commit, VMs
 * of its sandbox provider, a project API key made for this build only and its push pipeline in
 * process; a builder that says it uses no VM or no key (`uses`) gets none. When the builder ends,
 * in every case, the core deletes the VMs it left and revokes the key. A builder that does not
 * return within 5 minutes after the time limit ends the build `timed_out`, and the loan ends the
 * same way. The build then waits for
 * its version (`phase` `image`); the drain step `simulated_sandbox_builds` does the rest.
 */
export async function runSandboxBuild(
  projectId: string,
  payload: BuildJobPayload,
  deps: BuildJobDeps,
): Promise<void> {
  // One build of a code agent at a time: a build that cannot claim stays queued, and the drain
  // step queues it again.
  if (!(await deps.builds.claim(payload.buildId, deps.now()))) return;
  const build = await deps.builds.get(payload.buildId);
  if (!build || build.projectId !== projectId) return;
  try {
    await buildWith(build, deps);
  } catch (error) {
    const kind = error instanceof Error ? error.name : typeof error;
    logger.error({ project_id: projectId, build_id: build.id, error_type: kind }, "build failed");
    await fail(build, "error", deps);
  }
}

async function buildWith(build: SandboxBuild, deps: BuildJobDeps): Promise<void> {
  const { projectId } = build;
  const agent = await deps.agent(projectId, build.codeAgentId);
  const organizationId = await deps.organizationOf(projectId);
  const uses = { vm: true, pushKey: true, ...deps.builder?.uses };
  if (!deps.builder || (uses.vm && !deps.vms) || !agent?.agentKey || !organizationId) {
    return fail(build, "not_configured", deps);
  }
  // Before the hold: a throw here holds nothing, and the hold is settled only in the `finally`.
  const callback = deps.callbackUrl().replace(/\/+$/, "");
  const vms = uses.vm && deps.vms ? lendVms(deps.vms, projectId, hostOf(callback)) : noVms();
  const subject = { organizationId, projectId };
  const day = deps.now().toISOString().slice(0, 10);
  const daily = await deps.limits.dailyBudgetUsd(subject, "repo_builder");
  const held: number = BUILD_LIMITS.budgetUsd;
  if (daily !== null && !(await deps.spend.hold(organizationId, day, held, daily))) {
    return fail(build, "daily_budget", deps);
  }
  // Nothing is spent until the builder starts; a builder that started may have spent its hold.
  let spent = 0;
  const started = deps.now().getTime();
  let key: { id: string; plaintext: string } | null = null;
  // The version a builder pushed in the process of the core, with no key.
  let inProcess: string | null = null;
  // The sandbox a key push named that is not the code agent's own: the build fails `wrong_sandbox`.
  let wrongName: string | null = null;
  // The log line of an in-process push whose name the core changed to the pinned one.
  let renamed: string | null = null;
  try {
    const sandboxName = await pinnedSandbox(build, agent.facts.name, deps);
    // A builder that pushes with no key gets none.
    if (uses.pushKey) {
      key = await deps.keys.create(projectId, `Ratel builder ${build.id.slice(0, 8)}`);
      await deps.builds.patch(build.id, { buildKeyId: key.id });
    }
    const cases = await deps.traces.cases(projectId, agent.agentKey, MAX_REPLAY_CASES);
    const toolNames = agent.facts.tools.map((tool) => tool.name);
    const request: SandboxBuildRequest = {
      buildId: build.id,
      projectId,
      organizationId,
      agent: agent.facts,
      commitSha: build.commitSha,
      cases,
      limits: { usd: BUILD_LIMITS.budgetUsd, minutes: BUILD_LIMITS.builderMs / 60_000 },
      toolNames,
      ratelApiUrl: `${callback}/api/v1`,
      sandboxName,
    };
    const pushVersion = deps.pushVersion;
    const lent = key;
    spent = held;
    const result = await withinTime(
      deps.builder.build(request, {
        readRepository: () => deps.tarball(projectId, agent.repositoryId, build.commitSha),
        vm: vms.vm,
        pushKey: async () => {
          if (!lent) throw new Error("This build has no push key: the builder said it needs none.");
          return lent.plaintext;
        },
        ...(pushVersion
          ? {
              pushVersion: async (version) => {
                if (inProcess) throw new Error("A build pushes one version.");
                // The core names the version itself: a build never fails on the name it wrote.
                const named = version.config.name;
                if (named !== sandboxName) {
                  renamed = renamedText(named, sandboxName);
                  logger.info(
                    { project_id: projectId, build_id: build.id },
                    "build version renamed to the code agent's sandbox",
                  );
                }
                const config = { ...version.config, name: sandboxName };
                const { branch = null, pullRequest, pullRequestTitle = null } = build;
                const pinned = {
                  ...version,
                  config,
                  origin: buildOriginOf({ branch, pullRequest, pullRequestTitle }),
                };
                const pushed = await pushVersion(projectId, pinned).catch((error: unknown) => {
                  // A version made before the failure is this build's: it is withdrawn below.
                  if (error instanceof InProcessPushError) inProcess = error.versionId;
                  throw error;
                });
                inProcess = pushed.versionId;
                return pushed;
              },
            }
          : {}),
      }),
      BUILD_LIMITS.builderMs + RETURN_SLACK_MS,
      held,
      deps.wait,
    );
    const spendUsd = Number.isFinite(result.spendUsd) ? Math.max(0, result.spendUsd) : held;
    spent = spendUsd;
    deps.recordSpend(subject, spendUsd, deps.now().getTime() - started);
    const pushed = inProcess
      ? { id: inProcess as string }
      : key
        ? await deps.versions.pushedWith(projectId, key.id)
        : null;
    // A version pushed with the key is checked once it is there: it is withdrawn below.
    if (pushed && !inProcess) {
      const name = await deps.versions.sandboxOf(projectId, pushed.id);
      if (name && (await otherSandbox(build, name, deps))) wrongName = name;
    }
    const log = logOf(result, key?.plaintext ?? null);
    const note = wrongName ? wrongSandboxText(wrongName) : renamed;
    await deps.builds.patch(build.id, {
      spendUsd,
      log: note ? `${log.replace(/\n*$/, "\n")}${note}` : log,
      toolNotes: keptToolNotes(result.toolNotes ?? [], toolNames),
    });
    if (wrongName) {
      if (pushed) await deps.versions.withdraw(projectId, pushed.id, WITHDRAWN);
      return fail(build, "wrong_sandbox", deps);
    }
    if (result.status !== "succeeded") {
      if (pushed) await deps.versions.withdraw(projectId, pushed.id, WITHDRAWN);
      return fail(build, reasonOfBuilder(result.status, result.refused), deps);
    }
    if (!pushed) return fail(build, "no_version", deps);
    const linked = await deps.builds.patch(build.id, {
      sandboxVersionId: pushed.id,
      phase: "image",
      phaseAt: deps.now(),
    });
    // The drain step ended the build while the builder worked: its version is not used.
    if (!linked) await deps.versions.withdraw(projectId, pushed.id, WITHDRAWN);
  } finally {
    await vms.release();
    if (key) await deps.keys.revoke(key.id);
    if (daily !== null) await deps.spend.settle(organizationId, day, held, spent);
  }
}

/**
 * The sandbox name of the build's version: the sandbox of the code agent's earlier builds. For its
 * first build, the agent's name as a sandbox name, unless a build of another code agent linked a
 * sandbox of that name: then that name with the start of the code agent's id. A sandbox that a
 * person pushed by hand does not stop it.
 */
async function pinnedSandbox(
  build: SandboxBuild,
  agentName: string,
  deps: Pick<BuildJobDeps, "versions">,
): Promise<string> {
  const own = await deps.versions.agentSandbox(build.projectId, build.codeAgentId);
  if (own) return own;
  const base = defaultSandboxName(agentName);
  if (!(await deps.versions.sandboxOfOtherAgent(build.projectId, base, build.codeAgentId))) {
    return base;
  }
  const suffix = build.codeAgentId
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase()
    .slice(0, 8);
  return `${base.slice(0, SANDBOX_NAME_MAX - suffix.length - 1).replace(/-+$/, "")}-${suffix}`;
}

/**
 * Whether `name`, the sandbox of a version pushed with the key, is not the code agent's: another
 * sandbox than the one of its earlier builds, or, for its first build, a sandbox that a build of
 * another code agent linked. So a build never makes a new newest version of another agent's sandbox.
 */
async function otherSandbox(
  build: SandboxBuild,
  name: string,
  deps: Pick<BuildJobDeps, "versions">,
): Promise<boolean> {
  const own = await deps.versions.agentSandbox(build.projectId, build.codeAgentId);
  if (own) return own !== name;
  return deps.versions.sandboxOfOtherAgent(build.projectId, name, build.codeAgentId);
}

function wrongSandboxText(name: string): string {
  return `The version names the sandbox "${name}", which is not the sandbox of this code agent: Ratel did not use it.`;
}

function renamedText(named: unknown, pinned: string): string {
  const was = typeof named === "string" ? `"${named.slice(0, 200)}"` : "no sandbox";
  return `The version named ${was}: Ratel pushed it to the sandbox "${pinned}" of this code agent.`;
}

/** A sandbox name (`ratel.yaml` `name`) made from an agent name: "agent" when nothing is left. */
function defaultSandboxName(agentName: string): string {
  const slug = agentName
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, SANDBOX_NAME_MAX)
    .replace(/-+$/, "");
  return slug || "agent";
}

async function fail(
  build: SandboxBuild,
  reason: BuildReason,
  deps: Pick<BuildJobDeps, "builds" | "now">,
) {
  await deps.builds.move(build.id, ["queued", "building"], "failed", { reason }, deps.now());
}

/**
 * The VMs one build is lent: each starts closed to inbound, with no snapshot, reaching only the
 * hosts the builder names and Ratel, and ends by itself after the build's time limit at the
 * latest. The builder can use only the VMs it started. `release` deletes the ones it left.
 */
function lendVms(
  provider: NonNullable<BuildJobDeps["vms"]>,
  projectId: string,
  ratelHost: string,
): { vm: SandboxBuildVm; release(): Promise<void> } {
  const live = new Set<string>();
  let released = false;
  const maxTtlS = BUILD_LIMITS.builderMs / 1000 + TTL_SLACK_S;
  const own = (vmRef: string) => {
    if (!live.has(vmRef)) throw new Error("This VM is not a VM of this build.");
  };
  return {
    vm: {
      async start({ egress, ttlS }) {
        if (released) throw new Error("The VMs of this build are no longer lent.");
        const allow = [...new Set([...egress, ratelHost])].filter(Boolean);
        const { vmRef } = await provider.startVm({
          projectId,
          purpose: "run",
          ttlS: Math.min(Math.max(60, Math.ceil(ttlS)), maxTtlS),
          labels: { "ratel-purpose": "builder" },
          network: { inbound: "closed", outbound: { mode: "allow", allow } },
          keepSnapshots: false,
        });
        if (released) {
          // A start that ended after the loan: the VM is not lent.
          await deleteQuietly(provider, vmRef);
          throw new Error("The VMs of this build are no longer lent.");
        }
        live.add(vmRef);
        return { vmRef };
      },
      async writeFile(vmRef, file) {
        own(vmRef);
        if (!WRITABLE_PATH.test(file.path)) {
          throw new Error("A builder writes files only under /home/user or /tmp.");
        }
        await provider.writeFile(vmRef, { ...file, size: file.body.byteLength });
      },
      async exec(vmRef, request) {
        own(vmRef);
        return provider.exec(vmRef, request);
      },
      async delete(vmRef) {
        own(vmRef);
        await provider.deleteVm(vmRef);
        live.delete(vmRef);
      },
    },
    async release() {
      released = true;
      for (const vmRef of live) await deleteQuietly(provider, vmRef);
      live.clear();
    },
  };
}

/** The VMs of a builder that uses none: each start is refused. */
function noVms(): { vm: SandboxBuildVm; release(): Promise<void> } {
  const refuse = async (): Promise<never> => {
    throw new Error("This build has no VMs: the builder said it needs none.");
  };
  return {
    vm: { start: refuse, writeFile: refuse, exec: refuse, delete: refuse },
    async release() {},
  };
}

async function deleteQuietly(
  provider: NonNullable<BuildJobDeps["vms"]>,
  vmRef: string,
): Promise<void> {
  await provider.deleteVm(vmRef).catch((failure: unknown) => {
    // The VM's TTL still ends it.
    const kind = failure instanceof Error ? failure.name : "unknown";
    logger.warn({ vm_ref: vmRef, error_type: kind }, "builder vm not deleted");
  });
}

/**
 * The builder's result, or `timed_out` when it does not return within `ms`: then its spend is
 * taken as `heldUsd`, and the loan ends as after any result.
 */
async function withinTime(
  build: Promise<SandboxBuildResult>,
  ms: number,
  heldUsd: number,
  wait?: (ms: number) => Promise<void>,
): Promise<SandboxBuildResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = (
    wait
      ? wait(ms)
      : new Promise<void>((done) => {
          timer = setTimeout(done, ms);
        })
  ).then(
    (): SandboxBuildResult => ({
      status: "timed_out",
      reason: "The builder did not return within its time limit.",
      log: "",
      spendUsd: heldUsd,
      toolNotes: [],
    }),
  );
  // A builder that ends after the time limit is not awaited: its failure is not unhandled.
  build.catch(() => undefined);
  try {
    return await Promise.race([build, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The builder's log with its reason at the end, the push key removed, the end only. */
function logOf(result: SandboxBuildResult, pushKey: string | null): string {
  const text = typeof result.log === "string" ? result.log : "";
  const full = result.reason ? `${text.replace(/\n*$/, "\n")}${result.reason}` : text;
  return createRecordingRedactor(pushKey ? [pushKey] : [])
    .text(full)
    .slice(-MAX_LOG_CHARS);
}

function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).hostname : "";
}
