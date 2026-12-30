import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import { getLogger } from "@/lib/platform/logger";
import { caseContentSchema } from "../evals/domain/case";
import {
  type EvalDefinition,
  type EvalScorer,
  evalScorersSchema,
  MAX_EVAL_NAME_CHARS,
  MAX_EVAL_TRIALS,
} from "../evals/domain/eval";
import type { McpTargetKind } from "../evals/domain/target";
import type { DatasetStore, NewRow } from "../evals/ports/dataset-store";
import type { EvalStore } from "../evals/ports/eval-store";
import { MAX_DOCKERFILES } from "../repositories/code-mcp-servers/domain/container";
import type { DockerfileFacts } from "../repositories/code-mcp-servers/domain/dockerfile";
import type {
  SandboxRun,
  SandboxVersionSummary,
  StartRunOptions,
  StartRunResult,
} from "../sandboxes";
import { serverSandboxName } from "../sandboxes/domain/server-image";
import type { SandboxVersion, VersionStatus } from "../sandboxes/domain/version";
import { SOURCE_BUILD_DEADLINE_MS } from "../sandboxes/image-build-job";
import type { VersionStore } from "../sandboxes/ports/version-store";
import type { RunProgram } from "../sandboxes/runs";
import { hasRequest } from "./agent/conversation";
import type { ReferenceAgent } from "./agent/port";
import { imageConfigOf, imageOutdated } from "./build";
import { directCallSchema } from "./domain/direct-call";
import type { HostView } from "./domain/hosts";
import { type EvalProfile, hostSchema, profileSchema, serverProblem } from "./domain/profile";
import {
  type CodeSettings,
  codeSettings,
  defaultProfile,
  dockerfileRead,
  profileOf,
  withCodeSettings,
} from "./domain/settings";
import { adviceFor, type SetupState, setupOf } from "./domain/setup";
import { decideEgress, type HostDns } from "./egress";
import { hostViews } from "./host-views";
import type { ProductionHosts } from "./production-hosts";
import { agentTask, directCall, readTools, type ServerWork, serverProgram } from "./program";
import {
  openProfileSecrets,
  type ProfileSecretsDeps,
  type SetSecretResult,
  setProfileSecret,
  setSecretNames,
} from "./secrets";
import type { ServerTool } from "./server/client";
import type { EvalServer, McpEvalStore } from "./store";
import { type TraceCase, type TraceCasesDeps, traceCases } from "./trace-cases";

/**
 * What a person does with the evals of an MCP server, for the console and the MCP operations: they
 * both call these functions. A caller checks the `evals` switch and the access to the project
 * before. Each function reads the server in its project first, so an id of another project is not
 * found.
 */
export type McpEvalDeps = ProfileSecretsDeps & {
  store: McpEvalStore;
  /** The versions of the images of servers. */
  versions: Pick<VersionStore, "list" | "get" | "newestReady">;
  productionHosts(projectId: string, serverKey: string | null): Promise<ProductionHosts>;
  dns: HostDns;
  /** Whether a person turned on content reading (`trace-consent.ts`). */
  traceConsent(projectId: string): Promise<boolean>;
  hasTraceRows(projectId: string, versionIds: readonly string[]): Promise<boolean>;
  agent: ReferenceAgent;
  traceCases: TraceCasesDeps;
  turnsOfProject(projectId: string, turnIds: readonly string[]): Promise<Set<string>>;
  /** Why this deployment runs no server, or null. */
  providerProblem(): string | null;
  startRun(
    versionId: string,
    input: unknown,
    options: StartRunOptions & { program: RunProgram },
  ): Promise<StartRunResult>;
  getRun(projectId: string, runId: string): Promise<SandboxRun | null>;
  /** Queues the job of the builds that wait. */
  queueBuild(projectId: string): Promise<void>;
  evals: Pick<EvalStore, "create" | "list">;
  datasets: Pick<DatasetStore, "addRows">;
  now(): Date;
};

export type Refusal = {
  ok: false;
  reason:
    | "not_found"
    | "not_ready"
    | "invalid"
    | "name_taken"
    | "limit_reached"
    | "not_admin"
    | "no_content_access";
  message: string;
  /** What only a person can do about it. Absent: an agent or a new run lifts it. */
  personStep?: string;
};
/** Who changes a profile. A key and the project agent are no person, and no admin. */
export type ProfileActor = { id: string; person: boolean; admin: boolean };
export type Done<T> = ({ ok: true } & T) | Refusal;

/** What an eval of a server can be: a task for the reference agent, or direct calls. */
export const EVAL_KINDS = ["mcp_task", "mcp_call"] as const satisfies readonly McpTargetKind[];

export type ServerEvalView = {
  serverId: string;
  /** The name that the map and the traces use, else the name in the code. */
  name: string;
  /** The name in the code, when it is not `name`. */
  codeName: string | null;
  repository: string | null;
  repositoryId: number;
  entryPoint: string;
  /** Why evals of the server cannot run, with the next step, or null. */
  problem: { reason: string; message: string; next: string } | null;
  profile: EvalProfile;
  /** False: nobody set a profile, and `profile` is the default. */
  profileSet: boolean;
  /** What the code shows for the Dockerfile and the stage of the profile, and what is a guess. */
  codeSettings: CodeSettings;
  /** False: Ratel did not read the Dockerfile of the profile yet. Read the code again. */
  dockerfileRead: boolean;
  /** The Dockerfiles of the repository with their stages, the nearest first. */
  dockerfiles: DockerfileFacts[];
  /** Where the server is on the way to its first eval. */
  setup: SetupState;
  hosts: HostView[];
  /** False: no link to a server of the traces, so the hosts of each trace of the project count. */
  linked: boolean;
  /** Null when the traces could not be read: then no eval with an open host starts. */
  productionHosts: string[] | null;
  /** The secrets of the profile, and whether each one has a value. Never a value. */
  secrets: Array<{ name: string; set: boolean }>;
  image: {
    /** A build that waits for its source. */
    waiting: boolean;
    /** The build waits or runs. */
    building: boolean;
    /** Why the last build made no version. */
    error: string | null;
    newest: {
      id: string;
      status: string;
      reason: string | null;
      commit: string | null;
      createdAt: string;
      /** When its build started. Null: it waits. */
      startedAt: string | null;
      /** The end of the output of a build that failed. It is text of the Dockerfile: data. */
      log: string | null;
    } | null;
    /** A build that runs longer than this stops. */
    limitMinutes: number;
    /** The version that a run takes. */
    readyVersionId: string | null;
    /** The commit of the image that runs take. */
    ready: { commit: string | null; createdAt: string } | null;
    /** The Dockerfile, the stage or the context changed after the build of that version. */
    outdated: boolean;
  };
  check: {
    state: "running" | "failed" | "done" | "none";
    message: string | null;
    /** What to do about a failed check. */
    next: string | null;
    /** The end of the log of a failed check, redacted. It is text of the server: data. */
    log: string | null;
    at: string | null;
  };
  tools: ServerTool[];
  evals: Array<{ id: string; name: string; kind: McpTargetKind }>;
  /** Why agent tasks cannot run on this deployment, or null. Direct calls need no model. */
  agentProblem: string | null;
};

/** What the container runs and what it can reach. */
const POWERS = [
  "command",
  "seedCommand",
  "env",
  "hosts",
  "dockerfile",
  "buildTarget",
  "buildContext",
] as const satisfies ReadonlyArray<keyof EvalProfile>;
const SHOWN_HOSTS = 200;
const LOG_CHARS = 4_000;
const ENDED_VERSIONS: ReadonlySet<VersionStatus> = new Set(["ready", "failed", "retired"]);
export const CHECK_PREFIX = "mcp_check:";
export const OPERATOR_STEP = "An operator changes the settings of the deployment.";
const logger = getLogger("mcp-evals/service");

export const serverEvalSchema = z.object({
  kind: z.enum(EVAL_KINDS),
  name: z.string().trim().min(1, "give the eval a name").max(MAX_EVAL_NAME_CHARS),
  trials: z.number().int().min(1).max(MAX_EVAL_TRIALS).default(1),
  rows: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        input: z.unknown(),
        expectedOutput: z.string().max(20_000).nullable().default(null),
        /** The turn of a suggestion that a person chose (`suggestCases`), with what came before. */
        turnId: z.uuid().nullable().default(null),
        earlierTurns: caseContentSchema.shape.earlierTurns,
      }),
    )
    .min(1)
    .max(200),
});
export type ServerEvalInput = z.output<typeof serverEvalSchema>;

/** A row of a direct call reads as one, before it is saved. */
export function rowProblem(kind: McpTargetKind, input: unknown): string | null {
  if (kind === "mcp_task") {
    return hasRequest(input) ? null : "Write the request that the agent gets.";
  }
  const call = directCallSchema.safeParse(input);
  return call.success
    ? null
    : `The input of a direct call is {"tool": "<name>", "arguments": {}}: ${call.error.issues[0]?.message ?? "not valid"}.`;
}

export async function listServers(projectId: string, deps: Pick<McpEvalDeps, "store">) {
  return (await deps.store.list(projectId))
    .filter(({ repository }) => repository !== null)
    .map((found) => ({
      serverId: found.server.id,
      ...namesOf(found),
      repositoryId: found.server.repositoryId,
      repository: found.repository?.fullName ?? null,
      entryPoint: found.server.entryPoint,
      problem: serverProblem(found.server),
      toolCount: found.evals?.tools?.length ?? found.server.tools.length,
      /** The tools that the last good check read. */
      toolsRead: found.evals?.tools?.length ?? 0,
      serverKey: found.serverKey,
    }));
}

/** `aliases: "later"`: with no DNS question. `getServerHosts` then reads the hosts apart. */
export async function getServer(
  subject: UsageSubject,
  serverId: string,
  deps: McpEvalDeps,
  { aliases = "now" }: { aliases?: "now" | "later" } = {},
): Promise<Done<{ server: ServerEvalView }>> {
  const { projectId } = subject;
  const found = await find(projectId, serverId, deps);
  if (!found) return notFound();
  const { server } = found;
  const profile = profileOf(server, found.evals?.profile);
  const sandboxName = serverSandboxName(serverId);
  const [production, permits, secretNames, versions, checkRun, evals, agentProblem] =
    await Promise.all([
      productionOrNull(found, deps),
      deps.store.permits(projectId, serverId),
      setSecretNames(projectId, serverId, deps),
      deps.versions.list(projectId, 1, { sandboxName }),
      found.evals?.checkRunId ? deps.getRun(projectId, found.evals.checkRunId) : null,
      deps.evals.list(projectId),
      deps.agent.problem(subject),
    ]);
  const ready = await deps.versions.newestReady(projectId, sandboxName);
  const [newest] = versions;
  const view: Omit<ServerEvalView, "setup"> = {
    serverId,
    ...namesOf(found),
    repository: found.repository?.fullName ?? null,
    repositoryId: found.server.repositoryId,
    entryPoint: found.server.entryPoint,
    problem: problemOf(found, deps),
    profile,
    profileSet: Boolean(found.evals?.profile),
    codeSettings: codeSettings(server, profile),
    dockerfileRead: dockerfileRead(server, profile.dockerfile),
    dockerfiles: server.container?.dockerfiles ?? [],
    hosts: await hostViews(profile.hosts, production, permits, aliases === "now" ? deps.dns : null),
    linked: found.serverKey !== null,
    productionHosts: production ? [...production].sort().slice(0, SHOWN_HOSTS) : null,
    secrets: profile.secretNames.map((name) => ({ name, set: secretNames.has(name) })),
    image: {
      waiting: Boolean(found.evals?.buildSha),
      building:
        Boolean(found.evals?.buildSha) ||
        (newest !== undefined && !ENDED_VERSIONS.has(newest.status)),
      error: found.evals?.buildError ?? null,
      newest: newest
        ? {
            id: newest.id,
            status: newest.status,
            reason: newest.reason,
            commit: newest.git?.commit ?? null,
            createdAt: newest.createdAt.toISOString(),
            startedAt: newest.buildStartedAt?.toISOString() ?? null,
            log: newest.status === "failed" ? endOf(newest.buildLog) : null,
          }
        : null,
      limitMinutes: SOURCE_BUILD_DEADLINE_MS / 60_000,
      readyVersionId: ready?.id ?? null,
      ready: ready
        ? { commit: ready.git?.commit ?? null, createdAt: ready.createdAt.toISOString() }
        : null,
      outdated: ready ? imageOutdated(ready, found) : false,
    },
    check: checkOf(checkRun, found.evals?.checkedAt ?? null),
    tools: found.evals?.tools ?? [],
    evals: evalsOfServer(evals, serverId),
    agentProblem,
  };
  return { ok: true, server: { ...view, setup: setupOf(view) } };
}

/** The hosts of the profile with their aliases: the part of a server that waits for DNS. */
export async function getServerHosts(
  projectId: string,
  serverId: string,
  deps: Pick<McpEvalDeps, "store" | "productionHosts" | "dns">,
): Promise<Done<{ hosts: HostView[] }>> {
  const found = await find(projectId, serverId, deps);
  if (!found) return notFound();
  const { hosts } = profileOf(found.server, found.evals?.profile);
  const [production, permits] = await Promise.all([
    productionOrNull(found, deps),
    deps.store.permits(projectId, serverId),
  ]);
  if (production === null) {
    return refused("not_ready", "Ratel could not read the production hosts of the server.");
  }
  return { ok: true, hosts: await hostViews(hosts, production, permits, deps.dns) };
}

/**
 * Writes the profile. A field that the caller leaves out keeps its value.
 *
 * A command can print a secret and send it to an open host. So when the server has a secret with a
 * value, only an admin changes {@link POWERS}: only an admin sets a secret too. And the word of a
 * person that the data is disposable is about the data that they saw: it ends when a caller that is
 * no person changes what the container uses.
 */
export async function saveProfile(
  projectId: string,
  serverId: string,
  by: ProfileActor,
  input: Record<string, unknown>,
  deps: McpEvalDeps,
): Promise<Done<{ profile: EvalProfile; dataWordEnded: boolean }>> {
  const found = await find(projectId, serverId, deps);
  if (!found) return notFound();
  const hasSecret = (await setSecretNames(projectId, serverId, deps)).size > 0;
  let done: Done<{ profile: EvalProfile; dataWordEnded: boolean }> = notFound();
  const change = (stored: EvalProfile | null): EvalProfile | null => {
    const before = profileOf(found.server, stored);
    const parsed = profileSchema.safeParse(withCodeSettings(before, input, found.server));
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      const where = issue?.path.map(String).join(".");
      const message = `${where ? `${where}: ` : ""}${issue?.message ?? "not valid"}`;
      done = refused("invalid", message);
      return null;
    }
    const changed = (field: keyof EvalProfile) =>
      !isDeepStrictEqual(before[field], parsed.data[field]);
    if (changed("dockerfile") && !inTheCode(parsed.data.dockerfile, found)) {
      done = refused("invalid", `dockerfile: The code has no ${parsed.data.dockerfile}.`);
      return null;
    }
    if (hasSecret && !by.admin && POWERS.some(changed)) {
      done = refused(
        "not_admin",
        "The server has a secret. Only an organization admin can change its image settings, command, seed command, variables and hosts, on the page of the server.",
      );
      return null;
    }
    const dataWordEnded =
      before.disposableData && !by.person && [...POWERS, "secretNames" as const].some(changed);
    const profile = dataWordEnded ? { ...parsed.data, disposableData: false } : parsed.data;
    done = { ok: true, profile, dataWordEnded };
    return profile;
  };
  await deps.store.changeProfile(projectId, serverId, change, by.id, deps.now());
  return done;
}

/** A person permits one host of production, or takes the permission back. `by` is that person. */
export async function permitHost(
  projectId: string,
  serverId: string,
  by: string,
  input: { host: string; permit: boolean },
  deps: McpEvalDeps,
): Promise<Done<{ host: string }>> {
  if (!(await find(projectId, serverId, deps))) return notFound();
  const host = hostSchema.safeParse(input.host);
  if (!host.success) return refused("invalid", host.error.issues[0]?.message ?? "not valid");
  if (input.permit) await deps.store.permit(projectId, serverId, host.data, by, deps.now());
  else await deps.store.revoke(projectId, serverId, host.data, by, deps.now());
  logger.info(
    { project_id: projectId, server_id: serverId, permit: input.permit },
    "production host permission changed",
  );
  return { ok: true, host: host.data };
}

/** Sets the value of a secret, and puts its name on the profile. */
export async function setSecret(
  projectId: string,
  serverId: string,
  by: string,
  input: { name: string; value: string },
  deps: McpEvalDeps,
): Promise<SetSecretResult | Refusal> {
  const found = await find(projectId, serverId, deps);
  if (!found) return notFound();
  const profile = profileOf(found.server, found.evals?.profile);
  const normal = defaultProfile(found.server);
  const prepared = POWERS.some((field) => !isDeepStrictEqual(profile[field], normal[field]));
  // From the first value on only an admin changes these fields. What is there now can be of a key.
  if (
    prepared &&
    found.evals?.profileBy !== by &&
    (await setSecretNames(projectId, serverId, deps)).size === 0
  ) {
    return refused(
      "not_ready",
      "Another person or an API key wrote the image settings, the command, the seed command, the variables or the hosts of this profile, and they decide where a secret can go. Check them and save the profile. Then set the secret.",
    );
  }
  const owner = { projectId, serverId, name: input.name, by };
  const saved = await setProfileSecret(owner, input.value, deps);
  if (saved.ok && !profile.secretNames.includes(input.name)) {
    const secretNames = [...profile.secretNames, input.name];
    return saveProfile(projectId, serverId, admin(by), { secretNames }, deps);
  }
  return saved;
}

/** Removes the value, and takes the name off the profile. */
export async function removeSecret(
  projectId: string,
  serverId: string,
  by: string,
  name: string,
  deps: McpEvalDeps,
): Promise<Done<object>> {
  const found = await find(projectId, serverId, deps);
  if (!found) return notFound();
  const { secretNames, tokenSecret } = profileOf(found.server, found.evals?.profile);
  const removed = await deps.secrets.remove(projectId, name, serverSandboxName(serverId));
  if (!secretNames.includes(name)) {
    return removed ? { ok: true } : refused("not_found", "The profile has no such secret.");
  }
  const change = {
    secretNames: secretNames.filter((one) => one !== name),
    tokenSecret: tokenSecret === name ? null : tokenSecret,
  };
  return saveProfile(projectId, serverId, admin(by), change, deps);
}

/** Asks for the image of the server at the commit that the last detection read. */
export async function buildServer(
  projectId: string,
  serverId: string,
  deps: McpEvalDeps,
): Promise<Done<{ commit: string }>> {
  const found = await find(projectId, serverId, deps);
  if (!found) return notFound();
  const problem = problemOf(found, deps);
  if (problem) return refused("not_ready", `${problem.message} ${problem.next}`);
  const config = imageConfigOf(found);
  if (!config.ok) return refused("not_ready", config.reason);
  const commit = found.server.detectedAtSha;
  await deps.store.askBuild(projectId, serverId, commit, deps.now());
  await deps.queueBuild(projectId);
  return { ok: true, commit };
}

/** Starts the server with its profile and reads its tools. It calls no tool. */
export async function checkServer(
  subject: UsageSubject,
  serverId: string,
  by: string,
  deps: McpEvalDeps,
): Promise<Done<{ runId: string }>> {
  const { projectId } = subject;
  const plan = await planRun(projectId, serverId, undefined, deps);
  if (!plan.ok) return plan;
  const work = readTools((tools) => deps.store.saveTools(projectId, serverId, tools, deps.now()));
  const started = await deps.startRun(plan.version.id, null, {
    ...subject,
    requestedBy: `${CHECK_PREFIX}${by}`,
    program: await plan.program(work),
  });
  if (!started.ok) return refused("limit_reached", started.message);
  await deps.store.saveCheckRun(projectId, serverId, started.run.id);
  return { ok: true, runId: started.run.id };
}

/**
 * Cases that the production traces of the server suggest. It writes nothing: a person chooses, and
 * `createServerEval` takes what they chose.
 */
export async function suggestCases(
  projectId: string,
  serverId: string,
  kind: McpTargetKind,
  deps: McpEvalDeps,
): Promise<Done<{ cases: TraceCase[] }>> {
  const found = await find(projectId, serverId, deps);
  if (!found) return notFound();
  if (!(await deps.traceConsent(projectId))) return refused("no_content_access", NO_CONSENT);
  if (found.serverKey === null) {
    const message =
      "The server is not linked to a server of the traces. Link it in Settings, Repositories.";
    return refused("not_ready", message);
  }
  const tools = found.evals?.tools?.map(({ name }) => name) ?? found.server.tools;
  const server = { serverKey: found.serverKey, tools };
  return { ok: true, cases: await traceCases(projectId, server, kind, deps.traceCases) };
}

/**
 * Makes an eval of the server with its own dataset and its rows. The scorers are those of each
 * eval: the caller resolved them from the library.
 */
export async function createServerEval(
  projectId: string,
  serverId: string,
  by: string,
  { scorers, ...input }: ServerEvalInput & { scorers: readonly EvalScorer[] },
  deps: McpEvalDeps,
): Promise<Done<{ evalId: string }>> {
  const found = await find(projectId, serverId, deps);
  if (!found) return notFound();
  for (const row of input.rows) {
    const content = caseContentSchema.safeParse(row);
    const problem =
      rowProblem(input.kind, row.input) ??
      (content.success ? null : (content.error.issues[0]?.message ?? "not valid")) ??
      // Text of a trace stays bound to its turn: the consent of the project is about it.
      (row.earlierTurns.length > 0 && row.turnId === null
        ? "Earlier turns come from a trace. Give the turnId of the case too."
        : null);
    if (problem) return refused("invalid", `${row.name}: ${problem}`);
  }
  const fromTraces = await traceRowsProblem(projectId, input.rows, deps);
  if (fromTraces) return fromTraces;
  const checked = evalScorersSchema.safeParse(scorers);
  if (!checked.success) {
    return refused("invalid", checked.error.issues[0]?.message ?? "The scorers are not valid.");
  }
  if (!checked.data.some(({ gating }) => gating)) {
    return refused("invalid", "Give the eval at least one gating scorer.");
  }
  const made = await deps.evals.create({
    projectId,
    name: input.name,
    taskId: null,
    content: {
      target: { kind: input.kind, serverId },
      datasetId: null,
      sandboxName: null,
      sandboxVersionId: null,
      matrix: {},
      params: {},
      trials: input.trials,
      scorers: checked.data,
    },
    createdBy: by,
  });
  if (made === "name_taken")
    return refused("name_taken", "Another eval of the project has this name.");
  if (made === "dataset_not_found") throw new Error("the dataset of a new eval is missing");
  const datasetId = made.versions[0]?.datasetId ?? "";
  await deps.datasets.addRows(projectId, datasetId, input.rows.map(rowOf), by);
  return { ok: true, evalId: made.id };
}

/** One plan of a run of a server: its version, and the program with the network and the secrets. */
export type RunPlan = {
  ok: true;
  version: SandboxVersionSummary;
  profile: EvalProfile;
  program(work: ServerWork): Promise<RunProgram>;
};

/**
 * All that must be true before a server starts, read again for each run: the server is still in the
 * code, no production host is open without a permission, not by an alias either, and each secret has
 * a value in the profile. A read that fails stops the run.
 */
export async function planRun(
  projectId: string,
  serverId: string,
  asked: string | undefined,
  deps: McpEvalDeps,
): Promise<RunPlan | Refusal> {
  const found = await find(projectId, serverId, deps);
  if (!found) return notFound();
  const problem = problemOf(found, deps);
  if (problem) {
    // An agent reads the repository again, or links it again, with a tool.
    const byAgent = problem.reason === "missing" || problem.reason === "unlinked";
    const text = `${problem.message} ${problem.next}`;
    return refused("not_ready", text, byAgent ? undefined : problem.next);
  }
  const sandboxName = serverSandboxName(serverId);
  const version =
    asked === undefined || asked === "latest"
      ? await deps.versions.newestReady(projectId, sandboxName)
      : await deps.versions.get(projectId, asked);
  if (!version || version.name !== sandboxName) {
    const message =
      asked === undefined || asked === "latest"
        ? "The server has no image yet. Build it first, on the page of the server."
        : "The server has no such version.";
    return refused("not_ready", message);
  }
  if (version.status !== "ready") {
    return refused(
      "not_ready",
      `The version ${version.id} is ${version.status}. Run a version that is ready.`,
    );
  }
  const profile = profileOf(found.server, found.evals?.profile);
  let production: ProductionHosts = new Set();
  // With no open host there is no way out, so production cannot be reached.
  if (profile.hosts.length > 0) {
    try {
      production = await deps.productionHosts(projectId, found.serverKey);
    } catch (error) {
      logger.warn(
        { project_id: projectId, server_id: serverId, err: error },
        "production hosts not read",
      );
      return refused(
        "not_ready",
        "Ratel could not read the production hosts of the server, so it opens no host. Start the run again.",
      );
    }
  }
  const permits = await deps.store.permits(projectId, serverId);
  const egress = await decideEgress(profile.hosts, production, permits, deps.dns);
  if (!egress.ok) return refused("not_ready", egress.message, egress.personStep);
  const secrets = await openProfileSecrets(projectId, serverId, profile.secretNames, deps);
  if (!secrets.ok) {
    const { missing, message } = secrets;
    const step = `An admin of the organization sets ${missing.join(", ")} under Secrets on the page of the server. Never ask for a secret value or pass one to a tool.`;
    return refused("not_ready", message, missing.length > 0 ? step : OPERATOR_STEP);
  }
  return {
    ok: true,
    version: summaryOf(version),
    profile,
    program: async (work) =>
      serverProgram(
        { versionId: version.id, profile, secrets: secrets.values, egress: egress.policy },
        work,
      ),
  };
}

/** What a trial does with its row. */
export function workOf(
  kind: McpTargetKind,
  input: unknown,
  profile: EvalProfile,
  subject: UsageSubject,
  { agent }: Pick<McpEvalDeps, "agent">,
): ServerWork {
  switch (kind) {
    case "mcp_call":
      return directCall(input, profile);
    case "mcp_task":
      return agentTask(input, profile, subject, agent);
  }
}

function productionOrNull(
  { server, serverKey }: EvalServer,
  deps: Pick<McpEvalDeps, "productionHosts">,
): Promise<ProductionHosts | null> {
  return deps.productionHosts(server.projectId, serverKey).catch((error: unknown) => {
    logger.warn(
      { project_id: server.projectId, server_id: server.id, err: error },
      "production hosts not read",
    );
    return null;
  });
}

function namesOf(found: EvalServer): { name: string; codeName: string | null } {
  const code = codeNameOf(found);
  const name = found.serverKey ?? code;
  return { name, codeName: code === name ? null : code };
}

function codeNameOf({ server, repository }: Pick<EvalServer, "server" | "repository">): string {
  return (
    server.name ??
    server.packageName ??
    server.folder.split("/").at(-1) ??
    repository?.fullName.split("/").at(-1) ??
    server.entryPoint
  );
}

const NO_CONSENT =
  "Ratel suggests no case from the traces of this project: nobody turned on content reading for it. A person turns it on in the settings of the project, or writes the cases by hand.";

/** A row of a trace needs the consent of the project, and a turn of the project. */
async function traceRowsProblem(
  projectId: string,
  rows: ServerEvalInput["rows"],
  deps: McpEvalDeps,
): Promise<Refusal | null> {
  const turnIds = [...new Set(rows.flatMap(({ turnId }) => turnId ?? []))];
  if (turnIds.length === 0) return null;
  if (!(await deps.traceConsent(projectId))) return refused("no_content_access", NO_CONSENT);
  const known = await deps.turnsOfProject(projectId, turnIds);
  return turnIds.every((id) => known.has(id))
    ? null
    : refused("not_found", "A row names a turn that the project does not have.");
}

function find(projectId: string, serverId: string, deps: Pick<McpEvalDeps, "store">) {
  // Postgres refuses a text that is no UUID.
  return z.uuid().safeParse(serverId).success ? deps.store.get(projectId, serverId) : null;
}

/** The caller of a secret change is an admin: the route checked it. */
function admin(id: string): ProfileActor {
  return { id, person: true, admin: true };
}

/** Whether the last detection saw this Dockerfile. With no list, or a full one, the build tells. */
function inTheCode(dockerfile: string | null, { server }: Pick<EvalServer, "server">): boolean {
  const known = server.container?.dockerfiles ?? [];
  if (dockerfile === null || known.length === 0 || known.length >= MAX_DOCKERFILES) return true;
  return known.some(({ path }) => path === dockerfile);
}

function problemOf(found: EvalServer, deps: Pick<McpEvalDeps, "providerProblem">) {
  const problem = serverProblem(found.server);
  if (problem) return problem;
  if (!found.repository) {
    return {
      reason: "unlinked",
      message: "The project does not link the repository of this server any more.",
      next: "Link the repository again.",
    };
  }
  const provider = deps.providerProblem();
  return provider === null
    ? null
    : {
        reason: "provider",
        message: provider,
        next: OPERATOR_STEP,
      };
}

function checkOf(run: SandboxRun | null, checkedAt: Date | null): ServerEvalView["check"] {
  const quiet = { message: null, next: null, log: null, at: checkedAt?.toISOString() ?? null };
  if (!run) return { ...quiet, state: checkedAt ? "done" : "none" };
  if (run.status === "queued" || run.status === "running") return { ...quiet, state: "running" };
  if (run.status === "completed") return { ...quiet, state: "done" };
  const message = run.reason ?? "The check failed.";
  return {
    ...quiet,
    state: "failed",
    message,
    next: adviceFor(message),
    log: endOf(run.logs),
  };
}

function endOf(log: string | null | undefined): string | null {
  return log?.trim().slice(-LOG_CHARS) || null;
}

function evalsOfServer(all: readonly EvalDefinition[], serverId: string): ServerEvalView["evals"] {
  return all.flatMap(({ id, name, versions }) => {
    const target = versions[0]?.target;
    if (!target || target.kind === "sandbox" || target.serverId !== serverId) return [];
    return [{ id, name, kind: target.kind }];
  });
}

function rowOf(row: ServerEvalInput["rows"][number]): NewRow {
  const { name, input, expectedOutput, turnId, earlierTurns } = row;
  // With no turn: a row that a person wrote. No scorer reads a source output.
  return {
    kind: "trace",
    name,
    turnId,
    content: { input: input ?? null, earlierTurns, toolFixtures: [], expectedOutput },
    sourceOutput: null,
  };
}

function summaryOf(version: SandboxVersion): SandboxVersionSummary {
  const { id, projectId, sandboxId, name, git, status, createdAt } = version;
  return { id, projectId, sandboxId, name, git, status, createdAt, tools: [], params: [] };
}

function refused(reason: Refusal["reason"], message: string, personStep?: string): Refusal {
  return { ok: false, reason, message, ...(personStep ? { personStep } : {}) };
}

function notFound(): Refusal {
  return refused("not_found", "The project has no such MCP server.");
}
