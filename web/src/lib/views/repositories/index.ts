/** The public interface of the repositories module: other modules import only this file. */

export {
  listPullRequestChecks,
  MAX_LISTED_CHECKS,
  type PullRequestCheckView,
} from "./before-after/service";
export { BUILD_BRANCH_WORDS, buildBranchLine, buildBranchLines, ratelBuilds } from "./build-branch";
export { getSandboxBuild, type SandboxBuildPage } from "./builder/build-page";
export {
  type BuildNotify,
  buildNotifyOf,
  channelListed,
  type NotifyChoice,
  type NotifyError,
  type NotifyView,
  notifyForReader,
} from "./builder/domain/notify";
export {
  type BuildStage,
  type BuildStagesInput,
  type BuildStagesView,
  buildStages,
  type StageState,
} from "./builder/domain/stages";
export { BUILDER_UNAVAILABLE_MESSAGE } from "./builder/domain/state";
export { type SlackNotifyOptions, slackNotifyOptions } from "./builder/notify-options";
export {
  listPendingSandboxBuilds,
  type PendingSandboxBuild,
  sandboxesOfAgents,
} from "./builder/pending";
export {
  listSandboxBuilds,
  type SandboxBuildView,
  type SimulatedAgentView,
  type StartSandboxBuildResult,
  setSandboxBuildNotify,
  startSandboxBuild,
} from "./builder/view";
export { sandboxBuilderAvailable, simulatedOffer } from "./builder/wiring";
export {
  type CodeAgentList,
  type CodeAgentPatch,
  type CodeAgentView,
  codeAgentPatchSchema,
  listCodeAgents,
  listDetectionStatuses,
  readCodeAgents,
  redetectRepository,
  updateCodeAgent,
} from "./code-agents/service";
export type { DetectionStatus } from "./code-agents/status";
export {
  type CodeMcpServerList,
  type CodeMcpServerView,
  listCodeMcpServers,
  type McpServerLinkChoice,
  type McpServerLinkResult,
  mcpServerLinkChoiceSchema,
  setMcpServerLink,
} from "./code-mcp-servers/service";
export {
  type ConnectionDeps,
  type ConnectResult,
  connectOfferedInstallation,
  disconnectInstallation,
  type OfferedInstallation,
  offeredInstallations,
} from "./connection";
export {
  type CommitChange,
  type CommitChangeFile,
  readCommitChange,
} from "./events/commit-change";
export { GITHUB_EVENT_TYPES, type GithubEventType } from "./events/normalize";
export {
  DEFAULT_EVENT_LIMIT,
  type GithubEventFilter,
  type GithubEventPosition,
  type GithubEventView,
  type LinkedGithubEvent,
  listGithubEvents,
  listLinkedGithubEvents,
  MAX_EVENT_LIMIT,
} from "./events/store";
export { configuredGitHubApp } from "./github/app";
export { completeManifest } from "./github/manifest-flow";
export type {
  ChangedFile,
  CommitComparison,
  GitHubApp,
  InstallationRepository,
  RepositoryRef,
  RepositoryTree,
  TreeEntry,
} from "./github/port";
export {
  GitHubAppError,
  GitHubAppNotConfiguredError,
  RepositoryNotInstalledError,
} from "./github/port";
export { type ReadableLink, type RepositorySnapshot, readRepositoryAt } from "./github/read";
export { githubAppSettings, loadGitHubAppSettings } from "./github/settings";
export {
  type AvailableRepository,
  type LinkDeps,
  type LinkedRepository,
  type LinkResult,
  linkProjectRepository,
  listProjectRepositories,
  type ProjectRepositories,
  unlinkProjectRepository,
} from "./links";
export { type TraceCommit, traceCommitOf } from "./links/store";
export {
  RATEL_CLOUD_SIMULATED_DISCLOSURE,
  RATEL_CLOUD_SIMULATED_TITLE,
  type RatelCloudSimulatedSetting,
  type SetRatelCloudSimulatedResult,
} from "./ratel-cloud/consent";
export {
  loadRatelCloudSimulated,
  type RatelCloudSimulatedView,
  setRatelCloudSimulatedFor,
} from "./ratel-cloud/wiring";
export { releaseContextFor, releasesFor } from "./releases/service";
export type { Release, ReleaseContext } from "./releases/timeline";
export { releaseServiceDeps } from "./releases/wiring";
export { safeReturnTo, setupLanding } from "./return-to";
export { completeSetup, type SetupDeps, type SetupInput, type SetupResult } from "./setup";
export * from "./setup/index";
export {
  MAX_COUNTED_TRACES,
  type RepositoryCounts,
  repositoryStatusCounts,
} from "./status/counts";
export { type DisconnectResult, listRepositoryLinks, projectOrganizationId } from "./store";
export {
  commitChangeDeps,
  existingInstallationLink,
  type GitHubAppSetupView,
  gitHubAppReady,
  githubAppSetupView,
  githubAuthorizeLink,
  installLink,
  manifestCallbackDeps,
  repositoryConnectionDeps,
  repositoryLinkDeps,
  setupCallbackDeps,
} from "./wiring";
