export { setupPromptFor } from "@/lib/views/sandboxes/setup-prompt";
export {
  IMAGE_SOURCES,
  type ImageSource,
  proposedImageSource,
} from "../source-build/image-source";
export {
  CI_KEY_SCOPES,
  CI_SECRET_NAME,
  type CodeAgentForSetup,
  type ImageSourceResult,
  openSetupPullRequest,
  type ProvisionResult,
  provisionCiKey,
  type RepositorySetupDeps,
  SANDBOX_PATHS,
  type SandboxPath,
  type SandboxPathResult,
  SETUP_BRANCH,
  type SetupLink,
  type SetupPullRequestResult,
  type SetupRefusal,
  type SourceBuildStartResult,
  setImageSource,
  setSandboxPath,
  startSourceBuildFor,
} from "./service";
export {
  SETUP_STEPS,
  type SetupAgent,
  type SetupRepository,
  type SetupStatus,
  type SetupStep,
  setupStatus,
} from "./status";
export { WORKFLOW_PATH, workflowFor } from "./templates";
export { finishedSetup, loadSetupStatus } from "./view";
export { repositorySetupDeps } from "./wiring";
