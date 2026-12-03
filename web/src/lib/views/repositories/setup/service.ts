import { posix } from "node:path";
import type { GitHubApp, PullRequest, RepositoryRef } from "../github/port";
import { IMAGE_SOURCES, type ImageSource } from "../source-build/image-source";
import { isSafeConfigPath, WORKFLOW_PATH, workflowFor } from "./templates";

/**
 * The GitHub writes of the setup (decision wizard-key): the project key that the repository's
 * workflow uses, set as the Actions secret `RATEL_API_KEY` through the Ratel GitHub App, and a
 * pull request that adds `.github/workflows/ratel.yml`. Also the sandbox path of each code agent
 * (decision two-paths). Each call needs the project admin role and refuses a support session.
 *
 * The plain key exists only in memory, between its creation and the sealed secret: Ratel stores
 * its hash (`api_keys`) and its id (`project_repositories.ci_api_key_id`), never the key, and no
 * log line or result holds it. Ratel writes only the branch `ratel/setup`, never the default
 * branch.
 */

/** The secret that the workflow reads. */
export const CI_SECRET_NAME = "RATEL_API_KEY";
/** The branch of the setup pull request. */
export const SETUP_BRANCH = "ratel/setup";
/** What `ratel push --ci` and `ratel eval run` need, and nothing more. */
export const CI_KEY_SCOPES = [
  "sandboxes:read",
  "sandboxes:write",
  "evals:read",
  "evals:write",
] as const;

export const SANDBOX_PATHS = ["image", "simulated"] as const;
export type SandboxPath = (typeof SANDBOX_PATHS)[number];

export type SetupRefusal =
  | "not_found"
  | "not_admin"
  | "restricted"
  | "not_configured"
  | "not_installed"
  | "not_granted"
  | "repository_taken"
  | "bad_request"
  | "key_refused"
  | "github_failed"
  | "conflict"
  | "builder_unavailable";

export type Refused = { ok: false; reason: SetupRefusal; message?: string };

/** A linked repository, as the setup reads it. */
export type SetupLink = {
  projectId: string;
  repositoryId: number;
  fullName: string;
  installationId: number | null;
  defaultBranch: string;
  configPath: string;
  ciApiKeyId: string | null;
  /** The workflows that the setup pull request writes, per image agent. */
  setupWorkflows: SetupWorkflow[];
  /**
   * The project's grant of the link's installation still holds the repository, and the grant was
   * made with push access (`project_github_installations.push_access`). Ratel keeps no GitHub
   * token of the person, so this is the check before each write, not a new call to GitHub.
   */
  granted: boolean;
};

/** One workflow file of the setup pull request and the agent whose `ratel.yaml` it pushes. */
export type SetupWorkflow = { codeAgentId: string | null; path: string };

export type CodeAgentForSetup = {
  id: string;
  repositoryId: number;
  folder: string;
  name: string;
  configPath: string | null;
  dockerfilePath: string | null;
  sandboxPath: string | null;
  /** Where its image comes from (`ratel_build` or `ci`); null is `ci`. */
  imageSource?: ImageSource | null;
  status: string;
};

export type GeneratedKey = { plaintext: string; hash: string; prefix: string };

export interface RepositorySetupDeps {
  app: GitHubApp | null;
  /** The role of the person in the project's organization; null when they are not a member. */
  role(projectId: string, userId: string): Promise<"admin" | "member" | null>;
  /** A support session: an operator in a customer's organization may not write. */
  restricted(): Promise<boolean>;
  link(projectId: string, repositoryId: number): Promise<SetupLink | null>;
  /**
   * Another project's link of the same repository holds its CI setup: the Actions secret
   * `RATEL_API_KEY` (a CI key id) or the setup pull request of the branch `ratel/setup`. One
   * repository has one of each, so a second project's setup would take over the first one's CI.
   */
  setupHeldElsewhere(projectId: string, repositoryId: number): Promise<boolean>;
  /**
   * Moves the link's CI key id from `expected` to `keyId` (compare and set). False when the link
   * holds another id: a second setup changed it since this one read it.
   */
  setCiKey(
    projectId: string,
    repositoryId: number,
    keyId: string | null,
    expected: string | null,
  ): Promise<boolean>;
  setSetupPullRequest(
    projectId: string,
    repositoryId: number,
    url: string,
    workflows: SetupWorkflow[],
  ): Promise<void>;
  keys: {
    /** Why the project may not have a new key now (a hold, the key limit), or null. */
    refusal(projectId: string): Promise<string | null>;
    generate(): GeneratedKey;
    /** Stores the key's hash and prefix. Never the plain key. */
    insert(row: {
      projectId: string;
      name: string;
      keyHash: string;
      keyPrefix: string;
      scopes: string[];
    }): Promise<{ id: string }>;
    revoke(projectId: string, keyId: string): Promise<void>;
  };
  codeAgent(projectId: string, codeAgentId: string): Promise<CodeAgentForSetup | null>;
  codeAgents(projectId: string, repositoryId: number): Promise<CodeAgentForSetup[]>;
  setSandboxPath(projectId: string, codeAgentId: string, path: SandboxPath): Promise<void>;
  /**
   * Whether this deployment builds simulated sandboxes (`sandboxBuilderAvailable`). Without a
   * builder (the open-source edition) the `simulated` path is refused.
   */
  builderAvailable(projectId: string): boolean | Promise<boolean>;
  /** Queues the build of a simulated environment. */
  queueSimulatedBuild(projectId: string, codeAgentId: string): Promise<void>;
  /** Stores where the image of an `image` agent comes from, and sets its path to `image`. */
  setImageSource(projectId: string, codeAgentId: string, source: ImageSource): Promise<void>;
  /**
   * Starts the source build of the agent at the head of the repository's default branch, or gives
   * the one of that commit (`source-build/build.ts`).
   */
  startSourceBuild(projectId: string, codeAgentId: string): Promise<{ buildId: string }>;
  log(fields: Record<string, unknown>, message: string): void;
}

export type ProvisionResult =
  | { ok: true; keyId: string; keyPrefix: string; rotated: boolean; secretName: string }
  | Refused;

/**
 * Creates the CI key of a linked repository and sets it as the repository's Actions secret,
 * sealed. A second call rotates: a new key and secret, then the old key is revoked.
 *
 * No path leaves a live key that Ratel does not track. The link takes the new key id first, by
 * compare and set: when a second setup changed it since this one read it, this one revokes its
 * own key and answers `conflict`. When GitHub refuses the secret, the new key is revoked and the
 * link gets the old id back.
 */
export async function provisionCiKey(
  input: { projectId: string; repositoryId: number; userId: string },
  deps: RepositorySetupDeps,
): Promise<ProvisionResult> {
  const denied = await authorize(input.projectId, input.userId, deps);
  if (denied) return denied;
  const target = await reachableLink(input.projectId, input.repositoryId, deps);
  if (!target.ok) return target;
  const { link, repository, app } = target;

  const refusal = await deps.keys.refusal(input.projectId);
  if (refusal) return { ok: false, reason: "key_refused", message: refusal };

  const previous = link.ciApiKeyId;
  const generated = deps.keys.generate();
  const { id: keyId } = await deps.keys.insert({
    projectId: input.projectId,
    name: `GitHub Actions ${link.fullName}`,
    keyHash: generated.hash,
    keyPrefix: generated.prefix,
    scopes: [...CI_KEY_SCOPES],
  });
  const fields = {
    project_id: input.projectId,
    repository_id: input.repositoryId,
    api_key_id: keyId,
    key_prefix: generated.prefix,
  };
  const revoke = (id: string, message: string) =>
    safeRevoke(input.projectId, id, fields, message, deps);

  let moved: boolean;
  try {
    moved = await deps.setCiKey(input.projectId, input.repositoryId, keyId, previous);
  } catch (error) {
    await revoke(keyId, "ci key store failed; new key revoked");
    throw error;
  }
  if (!moved) {
    await revoke(keyId, "ci key changed by another setup; new key revoked");
    return { ok: false, reason: "conflict" };
  }

  try {
    await app.putRepositorySecret(repository, CI_SECRET_NAME, generated.plaintext);
  } catch (error) {
    await revoke(keyId, "ci key secret failed; new key revoked");
    let restored = false;
    try {
      restored = await deps.setCiKey(input.projectId, input.repositoryId, previous, keyId);
    } catch (restoreError) {
      deps.log({ ...fields, err: errorName(restoreError) }, "ci key id not restored");
    }
    // The link no longer names the old key: revoke it, so no live key is left untracked.
    if (!restored && previous)
      await revoke(previous, "old ci key revoked; its id was not restored");
    deps.log({ ...fields, err: errorName(error) }, "ci key secret failed");
    return { ok: false, reason: "github_failed" };
  }

  // The secret holds the new key: the old one is out of use.
  if (previous) await revoke(previous, "old ci key revoked");
  deps.log({ ...fields, rotated: previous !== null, user_id: input.userId }, "ci key provisioned");
  return {
    ok: true,
    keyId,
    keyPrefix: generated.prefix,
    rotated: previous !== null,
    secretName: CI_SECRET_NAME,
  };
}

export type SetupPullRequestResult =
  | { ok: true; pullRequest: PullRequest; reused: boolean; workflows: SetupWorkflow[] }
  | Refused;

/**
 * Opens the pull request of the setup into the default branch, from the branch `ratel/setup`. It
 * writes one workflow per image agent of the repository: `.github/workflows/ratel.yml` for one
 * agent, `ratel-<folder>.yml` for each of several (or `ratel.yml` for the repository's own
 * `ratel.yaml` when no agent is on the image path), and deletes the Ratel workflows that an
 * earlier setup wrote and that no agent needs now.
 *
 * When the pull request is open, the new commit goes on top of its branch (no force: a commit
 * that a person added stays), and the same pull request comes back. Else the branch starts again
 * from the head of the default branch.
 */
export async function openSetupPullRequest(
  input: { projectId: string; repositoryId: number; userId: string },
  deps: RepositorySetupDeps,
): Promise<SetupPullRequestResult> {
  const denied = await authorize(input.projectId, input.userId, deps);
  if (denied) return denied;
  const target = await reachableLink(input.projectId, input.repositoryId, deps);
  if (!target.ok) return target;
  const { link, repository, app } = target;
  // Ratel never writes the default branch, even one named like the setup branch.
  if (link.defaultBranch === SETUP_BRANCH) return { ok: false, reason: "bad_request" };

  const agents = (await deps.codeAgents(input.projectId, input.repositoryId)).filter(
    (agent) =>
      agent.sandboxPath === "image" &&
      agent.imageSource !== "ratel_build" &&
      agent.status !== "missing",
  );
  const workflows = setupWorkflows(link, agents);
  // GitHub reads `${{` in a workflow as an expression: such a path never goes into one.
  if (workflows.some((w) => !isSafeConfigPath(w.configPath))) {
    return { ok: false, reason: "bad_request" };
  }

  try {
    const existing = await app.findOpenPullRequest(repository, SETUP_BRANCH);
    const parentSha = await app.branchHead(
      repository,
      existing ? SETUP_BRANCH : link.defaultBranch,
    );
    const files: Record<string, string | null> = {};
    for (const workflow of workflows) files[workflow.path] = workflow.content;
    for (const old of link.setupWorkflows) {
      if (old.path in files) continue;
      if ((await app.readFile(repository, parentSha, old.path)) !== null) files[old.path] = null;
    }
    await app.writeBranch(repository, {
      branch: SETUP_BRANCH,
      baseSha: parentSha,
      force: existing === null,
      message: "Add the Ratel workflow",
      files,
    });
    const stored = workflows.map(({ codeAgentId, path }) => ({ codeAgentId, path }));
    const pullRequest =
      existing ??
      (await app.createPullRequest(repository, {
        title: "Add the Ratel workflow",
        body: pullRequestBody(workflows, link.ciApiKeyId !== null),
        head: SETUP_BRANCH,
        base: link.defaultBranch,
      }));
    await deps.setSetupPullRequest(input.projectId, input.repositoryId, pullRequest.url, stored);
    deps.log(
      {
        project_id: input.projectId,
        repository_id: input.repositoryId,
        pull_request: pullRequest.number,
        reused: existing !== null,
        workflows: stored.length,
        user_id: input.userId,
      },
      "setup pull request opened",
    );
    return { ok: true, pullRequest, reused: existing !== null, workflows: stored };
  } catch (error) {
    deps.log(
      { project_id: input.projectId, repository_id: input.repositoryId, err: errorName(error) },
      "setup pull request failed",
    );
    return { ok: false, reason: "github_failed" };
  }
}

/** The workflow files for the image agents of a repository, with their content. */
function setupWorkflows(
  link: SetupLink,
  agents: CodeAgentForSetup[],
): Array<SetupWorkflow & { content: string; configPath: string }> {
  const configOf = (agent: CodeAgentForSetup) =>
    agent.configPath ?? posix.join(agent.folder || ".", "ratel.yaml");
  if (agents.length <= 1) {
    const agent = agents[0];
    const configPath = agent ? configOf(agent) : link.configPath;
    return [
      {
        codeAgentId: agent?.id ?? null,
        path: WORKFLOW_PATH,
        configPath,
        content: workflowFor(configPath, link.defaultBranch),
      },
    ];
  }
  const taken = new Set<string>();
  return agents.map((agent) => {
    const base = slug(agent.folder) || "root";
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    taken.add(name);
    const configPath = configOf(agent);
    return {
      codeAgentId: agent.id,
      path: posix.join(posix.dirname(WORKFLOW_PATH), `ratel-${name}.yml`),
      configPath,
      content: workflowFor(configPath, link.defaultBranch, agent.folder || "."),
    };
  });
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** Revokes a key; a failure is logged with the key id (not secret) to revoke it by hand. */
async function safeRevoke(
  projectId: string,
  keyId: string,
  fields: Record<string, unknown>,
  message: string,
  deps: RepositorySetupDeps,
): Promise<void> {
  try {
    await deps.keys.revoke(projectId, keyId);
    deps.log({ ...fields, revoked_api_key_id: keyId }, message);
  } catch (error) {
    deps.log(
      { ...fields, revoke_failed_api_key_id: keyId, err: errorName(error) },
      "ci key revoke failed",
    );
  }
}

export type SandboxPathResult = { ok: true; path: SandboxPath; buildQueued: boolean } | Refused;

/**
 * Stores how the sandbox of a code agent runs: `image` (its Dockerfile, pushed by its CI) or
 * `simulated` (an environment that Ratel builds). `simulated` also queues the build; without a
 * builder in the deployment it is refused with `builder_unavailable` and nothing is stored.
 */
export async function setSandboxPath(
  input: { projectId: string; codeAgentId: string; path: SandboxPath; userId: string },
  deps: RepositorySetupDeps,
): Promise<SandboxPathResult> {
  const denied = await authorize(input.projectId, input.userId, deps);
  if (denied) return denied;
  if (!SANDBOX_PATHS.includes(input.path)) return { ok: false, reason: "bad_request" };
  const agent = await deps.codeAgent(input.projectId, input.codeAgentId);
  if (!agent) return { ok: false, reason: "not_found" };
  if (input.path === "simulated" && !(await deps.builderAvailable(input.projectId))) {
    return { ok: false, reason: "builder_unavailable" };
  }

  await deps.setSandboxPath(input.projectId, input.codeAgentId, input.path);
  let buildQueued = false;
  if (input.path === "simulated") {
    try {
      await deps.queueSimulatedBuild(input.projectId, input.codeAgentId);
      buildQueued = true;
    } catch (error) {
      deps.log(
        { project_id: input.projectId, code_agent_id: input.codeAgentId, err: errorName(error) },
        "simulated build not queued",
      );
    }
  }
  deps.log(
    {
      project_id: input.projectId,
      code_agent_id: input.codeAgentId,
      path: input.path,
      build_queued: buildQueued,
      user_id: input.userId,
    },
    "sandbox path set",
  );
  return { ok: true, path: input.path, buildQueued };
}

export type ImageSourceResult = { ok: true; source: ImageSource; buildId: string | null } | Refused;

/**
 * Stores where the image of a code agent comes from (decision build-on-ratel): `ratel_build`, Ratel
 * builds its Dockerfile at each commit, with no repository secret and no workflow; or `ci`, the
 * customer's CI runs `ratel push --ci`. Both set the path `image`. `ratel_build` needs the
 * Dockerfile that detection found, and starts the first build at the default branch's head.
 */
export async function setImageSource(
  input: { projectId: string; codeAgentId: string; source: ImageSource; userId: string },
  deps: RepositorySetupDeps,
): Promise<ImageSourceResult> {
  const denied = await authorize(input.projectId, input.userId, deps);
  if (denied) return denied;
  if (!IMAGE_SOURCES.includes(input.source)) return { ok: false, reason: "bad_request" };
  const agent = await deps.codeAgent(input.projectId, input.codeAgentId);
  if (!agent) return { ok: false, reason: "not_found" };
  if (input.source === "ratel_build" && !agent.dockerfilePath) {
    return {
      ok: false,
      reason: "bad_request",
      message: "Ratel found no Dockerfile for this agent.",
    };
  }
  await deps.setImageSource(input.projectId, input.codeAgentId, input.source);
  const buildId = input.source === "ratel_build" ? await startFirstBuild(input, deps) : null;
  deps.log(
    {
      project_id: input.projectId,
      code_agent_id: input.codeAgentId,
      image_source: input.source,
      build_id: buildId,
      user_id: input.userId,
    },
    "image source set",
  );
  return { ok: true, source: input.source, buildId };
}

export type SourceBuildStartResult = { ok: true; buildId: string } | Refused;

/**
 * Starts the source build of a `Build on Ratel` agent at the head of its default branch, or gives
 * the build of that commit. An agent on another source is refused with `bad_request`.
 */
export async function startSourceBuildFor(
  input: { projectId: string; codeAgentId: string; userId: string },
  deps: RepositorySetupDeps,
): Promise<SourceBuildStartResult> {
  const denied = await authorize(input.projectId, input.userId, deps);
  if (denied) return denied;
  const agent = await deps.codeAgent(input.projectId, input.codeAgentId);
  if (!agent) return { ok: false, reason: "not_found" };
  if (agent.sandboxPath !== "image" || agent.imageSource !== "ratel_build") {
    return {
      ok: false,
      reason: "bad_request",
      message: "Ratel does not build this agent's image.",
    };
  }
  const buildId = await startFirstBuild(input, deps);
  return buildId ? { ok: true, buildId } : { ok: false, reason: "github_failed" };
}

/** The first build of a `Build on Ratel` agent; null when it did not start (logged). */
async function startFirstBuild(
  input: { projectId: string; codeAgentId: string },
  deps: RepositorySetupDeps,
): Promise<string | null> {
  try {
    return (await deps.startSourceBuild(input.projectId, input.codeAgentId)).buildId;
  } catch (error) {
    deps.log(
      { project_id: input.projectId, code_agent_id: input.codeAgentId, err: errorName(error) },
      "source build not started",
    );
    return null;
  }
}

async function authorize(
  projectId: string,
  userId: string,
  deps: RepositorySetupDeps,
): Promise<Refused | null> {
  if (await deps.restricted()) return { ok: false, reason: "restricted" };
  const role = await deps.role(projectId, userId);
  if (role === null) return { ok: false, reason: "not_found" };
  if (role !== "admin") return { ok: false, reason: "not_admin" };
  return null;
}

async function reachableLink(
  projectId: string,
  repositoryId: number,
  deps: RepositorySetupDeps,
): Promise<{ ok: true; link: SetupLink; repository: RepositoryRef; app: GitHubApp } | Refused> {
  if (!deps.app) return { ok: false, reason: "not_configured" };
  const link = await deps.link(projectId, repositoryId);
  if (!link) return { ok: false, reason: "not_found" };
  if (link.installationId === null) return { ok: false, reason: "not_installed" };
  if (!link.granted) return { ok: false, reason: "not_granted" };
  if (await deps.setupHeldElsewhere(projectId, repositoryId)) {
    return { ok: false, reason: "repository_taken" };
  }
  return {
    ok: true,
    link,
    repository: { installationId: link.installationId, fullName: link.fullName },
    app: deps.app,
  };
}

function pullRequestBody(
  workflows: Array<SetupWorkflow & { configPath: string }>,
  secretSet: boolean,
): string {
  return [
    "This pull request adds the Ratel workflow of `ratel init --ci`:",
    "",
    ...workflows.map((w) => `- \`${w.path}\` for the agent of \`${w.configPath}\``),
    "",
    "- On each pull request and each push to the default branch, `ratel push --ci` sends the agent to Ratel as a version.",
    "- On each push to the default branch, `ratel eval run --compare-baseline` runs the evals and compares them with their baselines.",
    "",
    secretSet
      ? "Ratel set the repository secret `RATEL_API_KEY`."
      : "The workflow reads the repository secret `RATEL_API_KEY`. Set it from the setup in Ratel before you merge.",
  ].join("\n");
}

/** The kind of an error only: a message can echo a request. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}
