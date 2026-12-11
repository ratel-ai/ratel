import { setupPromptFor } from "@/lib/views/sandboxes/setup-prompt";
import { type ImageSource, proposedImageSource } from "../source-build/image-source";
import { SANDBOX_PATHS, type SandboxPath } from "./service";

/**
 * Where the setup of a project stands, from what is stored: the wizard opens at the first step
 * that is not done, so it keeps its place when the customer comes back.
 */

export const SETUP_STEPS = ["connect", "agents", "paths", "ci_key", "workflow", "done"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export type SetupStatusInput = {
  links: Array<{
    repositoryId: number;
    fullName: string;
    defaultBranch: string;
    installationId: number | null;
    ciApiKeyId: string | null;
    setupPullRequestUrl: string | null;
    setupWorkflows: Array<{ codeAgentId: string | null; path: string }>;
  }>;
  agents: Array<{
    id: string;
    repositoryId: number;
    name: string;
    folder: string;
    language: string;
    status: string;
    dockerfilePath: string | null;
    configPath: string | null;
    sandboxPath: string | null;
    imageSource?: ImageSource | null;
  }>;
  builds: Array<{
    codeAgentId: string;
    latest: { state: string; reasonText: string | null } | null;
  }>;
  /** Whether the deployment builds simulated sandboxes (`sandboxBuilderAvailable`). Default true. */
  builderAvailable?: boolean;
};

export type SetupAgent = {
  id: string;
  name: string;
  folder: string;
  language: string;
  dockerfilePath: string | null;
  configPath: string | null;
  sandboxPath: SandboxPath | null;
  /** Where the image comes from (`ratel_build` or `ci`); null is `ci`. */
  imageSource: ImageSource | null;
  /** The image source the Sandbox step selects first (`proposedImageSource`). */
  proposedImageSource: ImageSource;
  /** `image` when the agent has a Dockerfile or the deployment has no builder, else `simulated`. */
  proposedPath: SandboxPath;
  /** The newest build of a simulated agent: its state and why it waits or failed. */
  build: { state: string; reasonText: string | null } | null;
  /** For an image agent: the prompt for the customer's coding agent (null for a folder name the shell commands cannot hold). */
  setupPrompt: string | null;
};

export type SetupRepository = {
  repositoryId: number;
  fullName: string;
  defaultBranch: string;
  installed: boolean;
  ciKeySet: boolean;
  /** An image agent pushes from CI with the key. A repository of simulated agents needs none. */
  needsCiKey: boolean;
  setupPullRequestUrl: string | null;
  /** An image agent has no workflow in the setup pull request yet. */
  needsWorkflow: boolean;
  agents: SetupAgent[];
};

export type SetupStatus = {
  step: SetupStep;
  complete: boolean;
  repositories: SetupRepository[];
};

export function setupStatus(input: SetupStatusInput): SetupStatus {
  const builds = new Map(input.builds.map((b) => [b.codeAgentId, b.latest]));
  const builderAvailable = input.builderAvailable ?? true;
  const repositories = input.links.map((link): SetupRepository => {
    const agents = input.agents
      .filter((a) => a.repositoryId === link.repositoryId && a.status !== "missing")
      .map((a): SetupAgent => {
        const sandboxPath = asPath(a.sandboxPath);
        const latest = builds.get(a.id) ?? null;
        return {
          id: a.id,
          name: a.name,
          folder: a.folder,
          language: a.language,
          dockerfilePath: a.dockerfilePath,
          configPath: a.configPath,
          sandboxPath,
          imageSource: a.imageSource ?? null,
          proposedImageSource: proposedImageSource({
            imageSource: a.imageSource ?? null,
            dockerfilePath: a.dockerfilePath,
          }),
          proposedPath: a.dockerfilePath || !builderAvailable ? "image" : "simulated",
          build:
            sandboxPath === "simulated" && latest
              ? { state: latest.state, reasonText: latest.reasonText }
              : null,
          setupPrompt:
            sandboxPath === "image" && a.imageSource !== "ratel_build"
              ? setupPromptFor(a.folder || ".")
              : null,
        };
      });
    const covered = new Set(link.setupWorkflows.map((w) => w.codeAgentId));
    // A `Build on Ratel` agent needs no CI key and no workflow.
    const images = agents.filter(
      (a) => a.sandboxPath === "image" && a.imageSource !== "ratel_build",
    );
    return {
      repositoryId: link.repositoryId,
      fullName: link.fullName,
      defaultBranch: link.defaultBranch,
      installed: link.installationId !== null,
      ciKeySet: link.ciApiKeyId !== null,
      needsCiKey: images.length > 0 && link.ciApiKeyId === null,
      setupPullRequestUrl: link.setupPullRequestUrl,
      needsWorkflow:
        images.length > 0 &&
        (link.setupPullRequestUrl === null || images.some((a) => !covered.has(a.id))),
      agents,
    };
  });
  const step = stepOf(repositories);
  return { step, complete: step === "done", repositories };
}

function stepOf(repositories: SetupRepository[]): SetupStep {
  if (repositories.length === 0) return "connect";
  const agents = repositories.flatMap((r) => r.agents);
  if (agents.length === 0) return "agents";
  if (agents.some((a) => a.sandboxPath === null)) return "paths";
  if (repositories.some((r) => r.needsCiKey)) return "ci_key";
  if (repositories.some((r) => r.needsWorkflow)) return "workflow";
  return "done";
}

function asPath(value: string | null): SandboxPath | null {
  return SANDBOX_PATHS.find((path) => path === value) ?? null;
}
