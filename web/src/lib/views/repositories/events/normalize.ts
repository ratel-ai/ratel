import { z } from "zod";

/**
 * The pure normalizers of the GitHub events Ratel keeps (decision events-store). Each one reads
 * the fields it needs from a delivery's payload and returns one normalized event, or why the
 * delivery is ignored. The summary is a small subset; the payload itself is never kept.
 */

export const GITHUB_EVENT_TYPES = [
  "push",
  "pull_request",
  "review",
  "release",
  "deployment",
  "deployment_status",
  "workflow_run",
  "check_suite",
] as const;
export type GithubEventType = (typeof GITHUB_EVENT_TYPES)[number];

/** The `X-GitHub-Event` names kept, and the normalized type of each. */
export const GITHUB_EVENT_NAMES: Readonly<Record<string, GithubEventType>> = {
  push: "push",
  pull_request: "pull_request",
  pull_request_review: "review",
  release: "release",
  deployment: "deployment",
  deployment_status: "deployment_status",
  workflow_run: "workflow_run",
  check_suite: "check_suite",
};

/** A small normalized subset of the payload: short strings, numbers and booleans only. */
export type GithubEventSummary = Record<string, string | number | boolean | null>;

export type NormalizedGithubEvent = {
  repositoryId: number;
  repositoryName: string;
  type: GithubEventType;
  action: string | null;
  sha: string | null;
  branch: string | null;
  pullRequest: number | null;
  actorLogin: string | null;
  environment: string | null;
  conclusion: string | null;
  occurredAt: Date;
  /** The changed paths, when the event names them (a push). Null when it does not. */
  paths: string[] | null;
  summary: GithubEventSummary;
};

export type NormalizeResult = NormalizedGithubEvent | { ignored: string };

/** The longest text kept in a summary. */
const MAX_TEXT = 200;
const ZERO_SHA = /^0{40}$/;
const FULL_SHA = /^[0-9a-f]{40}$/;

const repository = z.object({ id: z.number(), full_name: z.string() });
const login = z.object({ login: z.string() }).nullish();
const sender = login;
const prRefs = z.array(z.object({ number: z.number() })).nullish();

/** Normalizes one delivery. `now` is the time of an event whose payload has none. */
export function normalizeGithubEvent(
  name: string,
  payload: unknown,
  now: Date = new Date(),
): NormalizeResult {
  const type = GITHUB_EVENT_NAMES[name];
  if (!type) return { ignored: `event ${name}` };
  const result = NORMALIZERS[type](payload, now);
  return result ?? { ignored: `${name} payload not understood` };
}

const NORMALIZERS: Record<
  GithubEventType,
  (payload: unknown, now: Date) => NormalizeResult | null
> = {
  push: normalizePush,
  pull_request: normalizePullRequest,
  review: normalizeReview,
  release: normalizeRelease,
  deployment: normalizeDeployment,
  deployment_status: normalizeDeploymentStatus,
  workflow_run: normalizeWorkflowRun,
  check_suite: normalizeCheckSuite,
};

const pushPayload = z.object({
  ref: z.string(),
  before: z.string(),
  after: z.string(),
  created: z.boolean().optional(),
  deleted: z.boolean().optional(),
  forced: z.boolean().optional(),
  repository: repository.extend({ pushed_at: z.number().nullish() }),
  pusher: z.object({ name: z.string().nullish() }).nullish(),
  sender,
  commits: z
    .array(
      z.object({
        added: z.array(z.string()).nullish(),
        removed: z.array(z.string()).nullish(),
        modified: z.array(z.string()).nullish(),
      }),
    )
    .nullish(),
  head_commit: z.object({ message: z.string() }).nullish(),
});

/**
 * `push`: the pushed head on a branch or a tag, with the paths its commits changed. Its time is
 * when it was pushed (`repository.pushed_at`, else when it arrived), never the commit's own date:
 * a commit made hours before its push, or rebased, keeps its old date.
 */
export function normalizePush(payload: unknown, now: Date): NormalizeResult | null {
  const parsed = pushPayload.safeParse(payload);
  if (!parsed.success) return null;
  const p = parsed.data;
  const deleted = p.deleted === true || ZERO_SHA.test(p.after);
  const tag = p.ref.startsWith("refs/tags/") ? p.ref.slice("refs/tags/".length) : null;
  const commits = p.commits ?? [];
  const paths = new Set<string>();
  for (const commit of commits) {
    for (const path of [
      ...(commit.added ?? []),
      ...(commit.removed ?? []),
      ...(commit.modified ?? []),
    ])
      paths.add(path);
  }
  return {
    ...base(p.repository),
    type: "push",
    action: null,
    sha: deleted ? null : p.after,
    branch: p.ref.startsWith("refs/heads/") ? p.ref.slice("refs/heads/".length) : null,
    pullRequest: null,
    actorLogin: p.sender?.login ?? p.pusher?.name ?? null,
    environment: null,
    conclusion: null,
    occurredAt: p.repository.pushed_at ? new Date(p.repository.pushed_at * 1000) : now,
    paths: [...paths].sort(),
    summary: {
      before: ZERO_SHA.test(p.before) ? null : p.before,
      commits: commits.length,
      headMessage: p.head_commit ? firstLine(p.head_commit.message) : null,
      tag,
      created: p.created === true,
      deleted,
      forced: p.forced === true,
    },
  };
}

const pullRequestPayload = z.object({
  action: z.string(),
  number: z.number(),
  repository,
  sender,
  pull_request: z.object({
    title: z.string(),
    draft: z.boolean().nullish(),
    merged: z.boolean().nullish(),
    merge_commit_sha: z.string().nullish(),
    updated_at: z.string().nullish(),
    closed_at: z.string().nullish(),
    merged_at: z.string().nullish(),
    head: z.object({ sha: z.string(), ref: z.string() }),
    base: z.object({ ref: z.string() }),
  }),
});

/**
 * `pull_request`: the head commit and branch. A closed pull request's conclusion is `merged` or
 * `closed`, and a merged one's summary holds its merge commit.
 */
export function normalizePullRequest(payload: unknown, now: Date): NormalizeResult | null {
  const parsed = pullRequestPayload.safeParse(payload);
  if (!parsed.success) return null;
  const p = parsed.data;
  const pr = p.pull_request;
  const merged = pr.merged === true;
  return {
    ...base(p.repository),
    type: "pull_request",
    action: p.action,
    sha: pr.head.sha,
    branch: pr.head.ref,
    pullRequest: p.number,
    actorLogin: p.sender?.login ?? null,
    environment: null,
    conclusion: p.action === "closed" ? (merged ? "merged" : "closed") : null,
    occurredAt: date(pr.merged_at) ?? date(pr.closed_at) ?? date(pr.updated_at) ?? now,
    paths: null,
    summary: {
      title: text(pr.title),
      baseBranch: pr.base.ref,
      draft: pr.draft === true,
      merged,
      mergeCommitSha: merged ? (pr.merge_commit_sha ?? null) : null,
    },
  };
}

const reviewPayload = z.object({
  action: z.string(),
  repository,
  sender,
  review: z.object({
    state: z.string(),
    commit_id: z.string().nullish(),
    submitted_at: z.string().nullish(),
    user: login,
  }),
  pull_request: z.object({
    number: z.number(),
    title: z.string(),
    head: z.object({ sha: z.string(), ref: z.string() }),
  }),
});

/** `pull_request_review`, kept as `review`: its state is the conclusion. */
export function normalizeReview(payload: unknown, now: Date): NormalizeResult | null {
  const parsed = reviewPayload.safeParse(payload);
  if (!parsed.success) return null;
  const p = parsed.data;
  return {
    ...base(p.repository),
    type: "review",
    action: p.action,
    sha: p.review.commit_id ?? p.pull_request.head.sha,
    branch: p.pull_request.head.ref,
    pullRequest: p.pull_request.number,
    actorLogin: p.review.user?.login ?? p.sender?.login ?? null,
    environment: null,
    conclusion: p.review.state.toLowerCase(),
    occurredAt: date(p.review.submitted_at) ?? now,
    paths: null,
    summary: { title: text(p.pull_request.title) },
  };
}

const releasePayload = z.object({
  action: z.string(),
  repository,
  sender,
  release: z.object({
    tag_name: z.string(),
    name: z.string().nullish(),
    target_commitish: z.string().nullish(),
    draft: z.boolean().nullish(),
    prerelease: z.boolean().nullish(),
    author: login,
    created_at: z.string().nullish(),
    published_at: z.string().nullish(),
  }),
});

/** `release`: the tag, and the commit or branch it targets. */
export function normalizeRelease(payload: unknown, now: Date): NormalizeResult | null {
  const parsed = releasePayload.safeParse(payload);
  if (!parsed.success) return null;
  const p = parsed.data;
  const target = p.release.target_commitish ?? null;
  const targetIsSha = target !== null && FULL_SHA.test(target);
  return {
    ...base(p.repository),
    type: "release",
    action: p.action,
    sha: targetIsSha ? target : null,
    branch: targetIsSha ? null : target,
    pullRequest: null,
    actorLogin: p.release.author?.login ?? p.sender?.login ?? null,
    environment: null,
    conclusion: null,
    occurredAt: date(p.release.published_at) ?? date(p.release.created_at) ?? now,
    paths: null,
    summary: {
      tag: p.release.tag_name,
      name: p.release.name ? text(p.release.name) : null,
      draft: p.release.draft === true,
      prerelease: p.release.prerelease === true,
    },
  };
}

const deployment = z.object({
  id: z.number(),
  sha: z.string(),
  ref: z.string().nullish(),
  task: z.string().nullish(),
  environment: z.string().nullish(),
  creator: login,
  created_at: z.string().nullish(),
});

const deploymentPayload = z.object({
  action: z.string().nullish(),
  repository,
  sender,
  deployment,
});

/** `deployment`: a commit asked to go to an environment. */
export function normalizeDeployment(payload: unknown, now: Date): NormalizeResult | null {
  const parsed = deploymentPayload.safeParse(payload);
  if (!parsed.success) return null;
  const p = parsed.data;
  return {
    ...base(p.repository),
    type: "deployment",
    action: p.action ?? null,
    sha: p.deployment.sha,
    branch: p.deployment.ref ?? null,
    pullRequest: null,
    actorLogin: p.deployment.creator?.login ?? p.sender?.login ?? null,
    environment: p.deployment.environment ?? null,
    conclusion: null,
    occurredAt: date(p.deployment.created_at) ?? now,
    paths: null,
    summary: { deploymentId: p.deployment.id, task: p.deployment.task ?? null },
  };
}

const deploymentStatusPayload = z.object({
  action: z.string().nullish(),
  repository,
  sender,
  deployment,
  deployment_status: z.object({
    state: z.string(),
    environment: z.string().nullish(),
    environment_url: z.string().nullish(),
    creator: login,
    created_at: z.string().nullish(),
  }),
});

/** `deployment_status`: its state (`success`, `failure`, `error`, …) is the conclusion. */
export function normalizeDeploymentStatus(payload: unknown, now: Date): NormalizeResult | null {
  const parsed = deploymentStatusPayload.safeParse(payload);
  if (!parsed.success) return null;
  const p = parsed.data;
  const status = p.deployment_status;
  return {
    ...base(p.repository),
    type: "deployment_status",
    action: p.action ?? null,
    sha: p.deployment.sha,
    branch: p.deployment.ref ?? null,
    pullRequest: null,
    actorLogin: status.creator?.login ?? p.sender?.login ?? null,
    environment: status.environment ?? p.deployment.environment ?? null,
    conclusion: status.state,
    occurredAt: date(status.created_at) ?? now,
    paths: null,
    summary: {
      deploymentId: p.deployment.id,
      environmentUrl: status.environment_url ? text(status.environment_url) : null,
    },
  };
}

const workflowRunPayload = z.object({
  action: z.string(),
  repository,
  sender,
  workflow_run: z.object({
    id: z.number(),
    name: z.string().nullish(),
    run_number: z.number().nullish(),
    event: z.string().nullish(),
    status: z.string().nullish(),
    conclusion: z.string().nullish(),
    head_sha: z.string(),
    head_branch: z.string().nullish(),
    actor: login,
    updated_at: z.string().nullish(),
    pull_requests: prRefs,
  }),
});

/** `workflow_run`: only `completed` is kept, with its conclusion. */
export function normalizeWorkflowRun(payload: unknown, now: Date): NormalizeResult | null {
  const parsed = workflowRunPayload.safeParse(payload);
  if (!parsed.success) return null;
  const p = parsed.data;
  if (p.action !== "completed") return { ignored: `workflow_run ${p.action}` };
  const run = p.workflow_run;
  return {
    ...base(p.repository),
    type: "workflow_run",
    action: p.action,
    sha: run.head_sha,
    branch: run.head_branch ?? null,
    pullRequest: run.pull_requests?.[0]?.number ?? null,
    actorLogin: run.actor?.login ?? p.sender?.login ?? null,
    environment: null,
    conclusion: run.conclusion ?? null,
    occurredAt: date(run.updated_at) ?? now,
    paths: null,
    summary: {
      runId: run.id,
      name: run.name ? text(run.name) : null,
      runNumber: run.run_number ?? null,
      trigger: run.event ?? null,
    },
  };
}

const checkSuitePayload = z.object({
  action: z.string(),
  repository,
  sender,
  check_suite: z.object({
    id: z.number(),
    head_sha: z.string(),
    head_branch: z.string().nullish(),
    conclusion: z.string().nullish(),
    updated_at: z.string().nullish(),
    app: z.object({ slug: z.string().nullish() }).nullish(),
    pull_requests: prRefs,
  }),
});

/** `check_suite`: only `completed` is kept, with its conclusion and the App that ran it. */
export function normalizeCheckSuite(payload: unknown, now: Date): NormalizeResult | null {
  const parsed = checkSuitePayload.safeParse(payload);
  if (!parsed.success) return null;
  const p = parsed.data;
  if (p.action !== "completed") return { ignored: `check_suite ${p.action}` };
  const suite = p.check_suite;
  return {
    ...base(p.repository),
    type: "check_suite",
    action: p.action,
    sha: suite.head_sha,
    branch: suite.head_branch ?? null,
    pullRequest: suite.pull_requests?.[0]?.number ?? null,
    actorLogin: p.sender?.login ?? null,
    environment: null,
    conclusion: suite.conclusion ?? null,
    occurredAt: date(suite.updated_at) ?? now,
    paths: null,
    summary: { suiteId: suite.id, app: suite.app?.slug ?? null },
  };
}

function base(repo: z.infer<typeof repository>) {
  return { repositoryId: repo.id, repositoryName: repo.full_name };
}

/** A GitHub timestamp, or null when it is missing or not a date. */
function date(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function firstLine(message: string): string {
  return text(message.split("\n", 1)[0] ?? "");
}

function text(value: string): string {
  return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1)}…` : value;
}
