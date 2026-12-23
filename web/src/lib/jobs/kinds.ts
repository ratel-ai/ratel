/** The job kind that reads an accepted import in the background (RC-40). */
export const RUN_IMPORT_JOB = "run_import" as const;

/** The job kind that builds a pushed sandbox version into an image. */
export const SANDBOX_IMAGE_BUILD_JOB = "sandbox_image_build" as const;

/** The job kind that runs the builder of a code agent's simulated sandbox (up to 25 minutes). */
export const REPOSITORY_SANDBOX_BUILD_JOB = "repository_sandbox_build" as const;

/** The job kind that builds a code agent's image from its repository at a commit (up to 20 minutes). */
export const REPOSITORY_SOURCE_BUILD_JOB = "repository_source_build" as const;

/**
 * The kinds that can take many minutes. Each has its own lane in the worker, and a running one does
 * not count against its project's cap.
 */
export const LONG_JOB_KINDS = [
  RUN_IMPORT_JOB,
  SANDBOX_IMAGE_BUILD_JOB,
  REPOSITORY_SANDBOX_BUILD_JOB,
  REPOSITORY_SOURCE_BUILD_JOB,
] as const;

/** The job kind that detects the code agents of a linked repository at a commit. */
export const REPOSITORY_DETECT_JOB = "repository_detect" as const;

/** The job kind that stores the source of MCP servers for an eval, and queues the build of their images. */
export const MCP_SERVER_BUILD_JOB = "mcp_server_build" as const;

/** The job kind that starts the before/after eval runs of a pull request's head commit. */
export const REPOSITORY_BEFORE_AFTER_JOB = "repository_before_after" as const;

/** The job kind that asks a model about each stored session issue (`views/health/issue-judge`). */
export const JUDGE_SESSION_ISSUES_JOB = "judge_session_issues" as const;
