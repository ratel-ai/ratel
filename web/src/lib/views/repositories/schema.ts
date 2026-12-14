import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { apiKeys, projects } from "@/lib/platform/projects/schema";
import { sandboxVersions } from "@/lib/views/sandboxes/schema";

/**
 * A project's GitHub repository and the commits that make its versions (RTL-408). See `docs/github-repositories.md`.
 */

/**
 * The repositories a project links: one or several (an agent, its tools, its prompts). GitHub's
 * repository id survives a rename; the name is for show.
 */
export const projectRepositories = pgTable(
  "project_repositories",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().default("github"),
    repositoryId: bigint("repository_id", { mode: "number" }).notNull(),
    fullName: text("full_name").notNull(),
    // The GitHub App installation that reaches it; tokens are minted per use, never stored.
    installationId: bigint("installation_id", { mode: "number" }),
    defaultBranch: text("default_branch").notNull(),
    // Branch patterns besides the default branch whose commits make versions (`release/*`).
    versionBranches: text("version_branches").array().notNull().default([]),
    pullRequests: boolean("pull_requests").notNull().default(true),
    // Where the agent's ratel.yaml is: a monorepo may hold several agents. Its folder is the
    // agent's: a change outside it touches nothing the agent runs.
    configPath: text("config_path").notNull().default("ratel.yaml"),
    // The project key that the repository's Actions secret RATEL_API_KEY holds. Only its id: the
    // key itself lives sealed in GitHub and as a hash in api_keys.
    ciApiKeyId: uuid("ci_api_key_id").references(() => apiKeys.id, { onDelete: "set null" }),
    // The pull request of the setup that adds the workflow, once Ratel opened it.
    setupPullRequestUrl: text("setup_pull_request_url"),
    // The workflow files of that pull request, and the image agent each one pushes.
    setupWorkflows: jsonb("setup_workflows")
      .$type<Array<{ codeAgentId: string | null; path: string }>>()
      .notNull()
      .default([]),
    linkedBy: text("linked_by").notNull(),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.provider, t.repositoryId] }),
    index("project_repositories_repository_idx").on(t.provider, t.repositoryId),
  ],
);

/**
 * A commit that makes a version. It comes from GitHub's webhook (`source` `webhook`: `queued` until
 * the builder takes it, then `building`, `ready` or `failed`) or from `ratel push` in the customer's
 * CI (`push`: built there, `building` while Ratel prepares its version). A push brings the diff
 * the selection reads; over the cap it is not kept (`diff_truncated`). A pull request from a fork
 * is never recorded. One row per
 * commit: the same code is one version, whether a push or a pull request named it.
 * `sandbox_version_id` is the version it built; a deleted version leaves the commit with none.
 */
export const repositoryCommits = pgTable(
  "repository_commits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    repositoryId: bigint("repository_id", { mode: "number" }).notNull(),
    sha: text("sha").notNull(),
    // What the change compares against: the branch's previous head, or the pull request's base.
    baseSha: text("base_sha"),
    branch: text("branch").notNull(),
    pullRequest: integer("pull_request"),
    title: text("title").notNull(),
    author: text("author"),
    status: text("status").notNull(),
    reason: text("reason"),
    sandboxVersionId: uuid("sandbox_version_id").references(() => sandboxVersions.id, {
      onDelete: "set null",
    }),
    source: text("source").notNull().default("webhook"),
    diff: text("diff"),
    diffTruncated: boolean("diff_truncated").notNull().default(false),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("repository_commits_commit_idx").on(t.projectId, t.repositoryId, t.sha),
    index("repository_commits_project_received_idx").on(t.projectId, t.receivedAt),
  ],
);

/**
 * The App installations a Ratel organization may link repositories from: one GitHub connection
 * for each project of the organization. A row is written only after GitHub reported the
 * installation for the member who connected it (that person's OAuth code), so an organization
 * never reaches a repository of an installation its member could not see. Each project links its
 * own repositories from it (`project_repositories`). Removing a project leaves the row; removing
 * the installation on GitHub removes its rows and its links. Migration 0149 (0150 copied the
 * grants of `project_github_installations` here).
 */
export const organizationGithubInstallations = pgTable(
  "organization_github_installations",
  {
    organizationId: uuid("organization_id").notNull(),
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    /** The login of the user or organization the App is installed on. */
    account: text("account").notNull(),
    /**
     * The repositories of the installation that the members who connected it reach on GitHub
     * (the union of each connection). The projects link only these: an installation can cover a
     * whole GitHub organization.
     */
    repositoryIds: bigint("repository_ids", { mode: "number" }).array().notNull().default([]),
    /**
     * The repositories of {@link repositoryIds} that one of those members can push to (or
     * administers): the setup writes (a secret, the setup branch) only to these. Per repository,
     * so a grant from before the push check (read-only repositories) never gains push access.
     */
    pushRepositoryIds: bigint("push_repository_ids", { mode: "number" })
      .array()
      .notNull()
      .default([]),
    grantedBy: text("granted_by").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.installationId] }),
    index("organization_github_installations_installation_idx").on(t.installationId),
  ],
);

/**
 * A member's GitHub installations, offered for 10 minutes after the in-app `Use an existing
 * installation` sign-in: GitHub listed them with the person's OAuth token (never stored), and the
 * person picks the one to connect to the organization. Only that person, in that organization,
 * reads the offer. Migration 0149.
 */
export const githubInstallationOffers = pgTable(
  "github_installation_offers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    organizationId: uuid("organization_id").notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    installations: jsonb("installations")
      .$type<Array<{ id: number; account: string; repositoryIds: number[] }>>()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("github_installation_offers_expires_idx").on(t.expiresAt)],
);

/**
 * Legacy: the installations granted to one project, before the grant moved to the organization
 * (`organization_github_installations`, migration 0150 copied these rows there). Nothing reads or
 * writes it now but the copy and the revoke of a removed installation. Drop it in a later
 * release, once no deployment can roll back to the per-project grant.
 */
export const projectGithubInstallations = pgTable(
  "project_github_installations",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    /** The login of the user or organization the App is installed on. */
    account: text("account").notNull(),
    /**
     * The repositories of the installation that the person who granted it reaches on GitHub. The
     * project links only these: an installation can cover a whole organization.
     */
    repositoryIds: bigint("repository_ids", { mode: "number" }).array().notNull().default([]),
    /**
     * The grant holds only repositories the person can push to (or administers). False for a
     * grant made before that check: the setup writes nothing through it until a new grant.
     */
    pushAccess: boolean("push_access").notNull().default(false),
    grantedBy: text("granted_by").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.installationId] }),
    index("project_github_installations_installation_idx").on(t.installationId),
  ],
);

/**
 * The GitHub webhook deliveries Ratel handled, by GitHub's `X-GitHub-Delivery` id, and by
 * `body:<sha256>` of the event and the signed body (the id is not signed). A redelivery of the
 * same id, or the same body under a new id, does nothing. Not tied to a project: one delivery can
 * touch several.
 */
export const githubDeliveries = pgTable("github_deliveries", {
  deliveryId: text("delivery_id").primaryKey(),
  event: text("event").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The GitHub App that an admin created from the console (GitHub's manifest flow), one row per
 * install (`id` is always `default`). The secrets are sealed with `RATEL_SECRET_KEY`
 * (`platform/secret-box`), each bound to its column. A `GITHUB_*` variable that is set wins over
 * its column (`github/settings.ts`).
 */
export const githubAppCredentials = pgTable("github_app_credentials", {
  id: text("id").primaryKey(),
  appId: text("app_id").notNull(),
  slug: text("slug").notNull(),
  clientId: text("client_id").notNull(),
  sealedPrivateKey: text("sealed_private_key").notNull(),
  sealedClientSecret: text("sealed_client_secret").notNull(),
  sealedWebhookSecret: text("sealed_webhook_secret").notNull(),
  /** The App's page on GitHub, and the account that owns it. */
  htmlUrl: text("html_url").notNull(),
  owner: text("owner").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type OrganizationGithubInstallationRow = typeof organizationGithubInstallations.$inferSelect;
export type GithubInstallationOfferRow = typeof githubInstallationOffers.$inferSelect;
export type ProjectRepositoryRow = typeof projectRepositories.$inferSelect;
export type RepositoryCommitRow = typeof repositoryCommits.$inferSelect;

export const COMMIT_STATUSES = ["queued", "building", "ready", "failed"] as const;
export type CommitStatus = (typeof COMMIT_STATUSES)[number];
