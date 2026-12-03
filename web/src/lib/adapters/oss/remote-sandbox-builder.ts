import { setTimeout as delay } from "node:timers/promises";
import {
  type Build,
  type CloudRemoteErrorCode,
  CLOUD_REMOTE_LIMITS as L,
  type RatelCloudClient,
  RatelCloudError,
  type StartBuildRequest,
} from "@/lib/contracts/cloud-remote";
import type {
  SandboxBuildAgent,
  SandboxBuildCase,
  SandboxBuilderPort,
  SandboxBuildRequest,
  SandboxBuildResult,
  SandboxBuildTools,
} from "@/lib/contracts/sandbox-builder";

/**
 * The sandbox builder of an open-source install with a Ratel Cloud key (ADR-0015): Ratel Cloud
 * builds, and Cloud never calls the install. The adapter uploads the repository (no file that can
 * hold a secret, see `packRepository`) and the redacted cases to the targets of `POST /builds`,
 * starts the build, polls `GET /builds/{id}` until it ends or its time limit passes, downloads the
 * bundle and pushes it with `tools.pushVersion`, in the process of the core. It uses no VM and no
 * push key of the core. It deletes the build on Cloud (`DELETE /builds/{id}`) when it has what it
 * needs, when the core no longer wants it, and when it dies locally. The core sets it only for a
 * project that turned Ratel Cloud on, when the key is set and Cloud builds for its organization.
 */
export type RemoteSandboxBuilderDeps = {
  client: RatelCloudClient;
  /** The repository as it may leave the install, with the lines it adds to the build log. */
  packRepository(
    tarball: Uint8Array,
    agent: Pick<SandboxBuildAgent, "folder" | "entryPoint">,
    maxBytes: number,
  ): Promise<{ tarball: Uint8Array; notes: string[]; tooLarge?: string }>;
  /** False once the core canceled or ended the build. Default: always true. */
  wanted?(buildId: string): Promise<boolean>;
  /** The wait between two polls. Default 5 seconds. */
  pollMs?: number;
  sleep?(ms: number): Promise<void>;
  now?(): number;
};

/** What a person reads for each error code of Ratel Cloud, in the build log and the console. */
export const RATEL_CLOUD_BUILD_ERROR_TEXT: Readonly<Record<CloudRemoteErrorCode, string>> = {
  unauthorized: "Ratel Cloud does not know RATEL_CLOUD_API_KEY. Check the key on the server.",
  forbidden_scope: "The Ratel Cloud key has no cloud:builds scope. Give the key that scope.",
  not_found: "Ratel Cloud does not know this build, or its remote services are off.",
  quota_exceeded: "A quota of the Ratel Cloud organization is reached. Build again when it resets.",
  budget_exceeded:
    "The daily builder budget of the Ratel Cloud organization is used. Build again tomorrow.",
  service_off: "Ratel Cloud does not build sandboxes for this organization now.",
  too_large: "The repository or the cases are larger than Ratel Cloud takes.",
  invalid: "Ratel Cloud refused the request of the build.",
};

const DEFAULT_POLL_MS = 5_000;
/** The adapter stops polling this long after the build's time limit: before the core does. */
const POLL_SLACK_MS = 2 * 60_000;

export function createRemoteSandboxBuilder(deps: RemoteSandboxBuilderDeps): SandboxBuilderPort {
  const sleep = deps.sleep ?? ((ms: number) => delay(ms));
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  const { client } = deps;

  async function cancel(buildId: string): Promise<void> {
    // Cloud also deletes a build's objects 24 hours after its end.
    await client.call("cancelBuild", { ids: { buildId } }).catch(() => undefined);
  }

  /** The build once it ends; `canceled` when the core no longer wants it; `late` past its time. */
  async function ended(
    request: SandboxBuildRequest,
    buildId: string,
  ): Promise<Build | "canceled" | "late"> {
    const deadline = now() + request.limits.minutes * 60_000 + POLL_SLACK_MS;
    for (;;) {
      await sleep(pollMs);
      if (deps.wanted && !(await deps.wanted(request.buildId))) return "canceled";
      const { build } = await client.call("getBuild", { ids: { buildId } });
      if (isEnd(build.state)) return build;
      if (now() > deadline) return "late";
    }
  }

  async function push(build: Build, tools: Required<Pick<SandboxBuildTools, "pushVersion">>) {
    const { bundle } = build;
    if (!bundle) throw new Error("Ratel Cloud gave no bundle for the build that succeeded.");
    const body = await client.download(bundle.download, bundle.bytes);
    await tools.pushVersion({
      config: bundle.config,
      bundle: { sha256: bundle.sha256, bytes: bundle.bytes },
      body,
    });
  }

  return {
    uses: { vm: false, pushKey: false },
    async build(request, tools) {
      const log: string[] = [];
      const pushVersion = tools.pushVersion?.bind(tools);
      if (!pushVersion) {
        return failed(log, "This Ratel cannot push a version in its own process: update it.");
      }
      let buildId: string | null = null;
      try {
        const packed = await deps.packRepository(
          await tools.readRepository(),
          request.agent,
          L.repositoryBytes,
        );
        log.push(...packed.notes);
        if (packed.tooLarge) {
          return failed(log, `${RATEL_CLOUD_BUILD_ERROR_TEXT.too_large} ${packed.tooLarge}`);
        }
        if (packed.tarball.byteLength > L.repositoryBytes) {
          return failed(log, RATEL_CLOUD_BUILD_ERROR_TEXT.too_large);
        }
        const cases = casesOf(request.cases);
        const created = await client.call("createBuild", {
          body: { repositoryBytes: packed.tarball.byteLength, casesBytes: cases.byteLength },
        });
        buildId = created.build.id;
        await client.upload(created.uploads.repository, packed.tarball, packed.tarball.byteLength);
        await client.upload(created.uploads.cases, cases, cases.byteLength);
        await client.call("startBuild", { ids: { buildId }, body: startOf(request) });
        const end = await ended(request, buildId);
        if (end === "canceled")
          return failed(log, "The build was canceled. Ratel Cloud deleted it.");
        if (end === "late") {
          return {
            ...failed(log, "Ratel Cloud did not end the build within its time limit."),
            status: "timed_out",
          };
        }
        if (end.state === "succeeded") await push(end, { pushVersion });
        return resultOf(end, request.toolNames, log);
      } catch (error) {
        return refused(error, log);
      } finally {
        if (buildId) await cancel(buildId);
      }
    },
  };
}

function isEnd(state: Build["state"]): boolean {
  return !["awaiting_upload", "queued", "running"].includes(state);
}

/** The cases as JSON, at most the cases and the bytes that Cloud takes. */
function casesOf(cases: readonly SandboxBuildCase[]): Uint8Array {
  const kept = cases.slice(0, L.buildCases);
  for (;;) {
    const bytes = new TextEncoder().encode(JSON.stringify(kept));
    if (bytes.byteLength <= L.casesBytes || kept.length === 0) return bytes;
    kept.pop();
  }
}

function startOf(request: SandboxBuildRequest): StartBuildRequest {
  return {
    agent: request.agent,
    commitSha: request.commitSha,
    toolNames: request.toolNames,
    limits: {
      usd: Math.min(request.limits.usd, L.buildUsd),
      minutes: Math.max(1, Math.min(Math.round(request.limits.minutes), L.buildMinutes)),
    },
  };
}

function resultOf(build: Build, toolNames: readonly string[], log: string[]): SandboxBuildResult {
  const status = build.state === "canceled" ? "failed" : build.state;
  return {
    status: status as SandboxBuildResult["status"],
    ...(status !== "succeeded"
      ? { reason: build.reason ?? `Ratel Cloud ended the build ${build.state}.` }
      : {}),
    log: [...log, build.logTail].filter(Boolean).join("\n"),
    spendUsd: build.spendUsd,
    toolNotes: build.toolNotes.filter((note) => toolNames.includes(note.name)),
  };
}

/** The end of a build that Ratel Cloud refused, or that died in this install. */
function refused(error: unknown, log: string[]): SandboxBuildResult {
  if (!(error instanceof RatelCloudError)) {
    const text =
      error instanceof Error && error.name !== "RatelCloudUnavailable"
        ? `The build stopped in this install: ${error.message}`
        : "Ratel Cloud did not answer. The build stopped.";
    return failed(log, text);
  }
  const reason = `Ratel Cloud refused the build (${error.code}): ${RATEL_CLOUD_BUILD_ERROR_TEXT[error.code]}`;
  const result = failed(log, reason);
  if (error.code === "budget_exceeded") return { ...result, status: "over_budget" };
  if (error.code === "service_off" || error.code === "quota_exceeded") {
    return { ...result, refused: error.code };
  }
  return result;
}

function failed(log: string[], reason: string): SandboxBuildResult {
  return { status: "failed", reason, log: log.join("\n"), spendUsd: 0, toolNotes: [] };
}
