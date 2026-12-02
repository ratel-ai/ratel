import type { RebuildOutcome } from "../builder/rebuild";
import type { AgentFolder } from "../events/rows";
import type { GithubEventInput } from "../events/store";
import type { SourceTriggerOutcome } from "../source-build/triggers";
import type { CommitInput, RepositoryLink } from "../store";
import type { CommitEvent } from "../webhook";

/**
 * A handler of GitHub webhook events. The receiver (`../receive.ts`) checks the signature, parses
 * the JSON, drops a delivery it already handled, and gives each handler of the event the links
 * of its repositories that have `githubRepositories` on. A new handler is one file here and one
 * line in `index.ts`.
 */
export type WebhookHandler = {
  /** The `X-GitHub-Event` names it takes. */
  events: readonly string[];
  /** Reads the payload: what to ignore, with why, or the repositories it is about and the work. */
  parse(event: string, payload: unknown): ParsedDelivery;
};

export type ParsedDelivery =
  | { ignored: string }
  | {
      /** GitHub's ids of the repositories the delivery is about. */
      repositoryIds: readonly number[];
      /**
       * Run even when no flag-on project links those repositories (`links` is then empty). For
       * clean-up that GitHub asks for, such as a removed installation.
       */
      always?: boolean;
      handle(context: HandlerContext): Promise<HandlerBody>;
    };

export type HandlerContext = {
  /** GitHub's `X-GitHub-Delivery` id, when the request carried one. */
  delivery: string | null;
  /** The links of those repositories with `githubRepositories` on. Empty only for `always`. */
  links: readonly RepositoryLink[];
  deps: HandlerDeps;
};

/** What the handlers write with. A handler that needs more takes it in its own file. */
export type HandlerDeps = {
  recordCommit(input: CommitInput): Promise<{ id: string; created: boolean }>;
  /** Queues the detection of a repository's code agents. Without it, no detection is queued. */
  queueDetection?(input: {
    projectId: string;
    repositoryId: number;
    sha: string;
  }): Promise<{ id: string }>;
  /** Starts the builds of simulated sandboxes a change needs. Without it, none starts. */
  rebuild?(link: RepositoryLink, event: CommitEvent): Promise<RebuildOutcome>;
  /** Starts the source builds (`Build on Ratel`) a change needs. Without it, none starts. */
  sourceBuild?(link: RepositoryLink, event: CommitEvent): Promise<SourceTriggerOutcome>;
  /** Queues the before/after of a pull request's head commit. Without it, none is queued. */
  queueBeforeAfter?(input: {
    projectId: string;
    repositoryId: number;
    pullRequest: number;
    headSha: string;
    baseSha: string;
  }): Promise<{ id: string }>;
  /** Stores GitHub events, once per project and delivery; the count stored. Without it, none. */
  storeEvents?(rows: readonly GithubEventInput[]): Promise<number>;
  /** The code agents of a project's repository with their folders, for an event's changed paths. */
  codeAgentFolders?(projectId: string, repositoryId: number): Promise<AgentFolder[]>;
};

export type RecordedCommit = {
  projectId: string;
  commitId: string;
  status: string;
  created: boolean;
};

export type SkippedProject = { projectId: string; reason: string };

/**
 * The answer to a handled delivery. `recorded` and `skipped` are always there (the commits it
 * recorded, the projects it passed over); a handler adds its own keys next to them.
 */
export type HandlerBody = {
  recorded?: RecordedCommit[];
  skipped?: SkippedProject[];
  [key: string]: unknown;
};
