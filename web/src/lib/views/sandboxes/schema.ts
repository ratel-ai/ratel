import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";
import type { RatelYaml } from "./domain/config";
import type { RunResponse, SmokeResult } from "./domain/contract";
import type { RunRequest } from "./domain/run";
import type { VersionSource } from "./domain/version";

/** The tables of Sandboxes (the `evals` flag). */

/** A sandbox: the name that the pushes of a project share. */
export const sandboxes = pgTable(
  "sandboxes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("sandboxes_project_name_idx").on(t.projectId, t.name)],
);

/**
 * One push of an image. Only the preparation columns (status, reason, snapshot, smoke, log, build
 * times) change after it, and the retention (status `retired`, then no snapshot).
 */
export const sandboxVersions = pgTable(
  "sandbox_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    sandboxId: uuid("sandbox_id")
      .notNull()
      .references(() => sandboxes.id, { onDelete: "cascade" }),
    // The parsed ratel.yaml (`ratel-yaml.schema.json`).
    config: jsonb("config").$type<RatelYaml>().notNull(),
    // The image id that the push named (`sha256:...`) and its platform. Null before images.
    imageDigest: text("image_digest"),
    imagePlatform: text("image_platform"),
    // Null when the push had no git information.
    gitCommit: text("git_commit"),
    gitDirty: boolean("git_dirty"),
    // Where the commit came from, as the push or the build recorded it (`domain/origin.ts`). Null
    // when it did not say: never looked up from the commit.
    gitBranch: text("git_branch"),
    gitPullRequest: integer("git_pull_request"),
    gitPullRequestTitle: text("git_pull_request_title"),
    bundleSha256: text("bundle_sha256").notNull(),
    bundleBytes: bigint("bundle_bytes", { mode: "number" }).notNull(),
    // The key that pushed. No foreign key: a deleted key must not change a version.
    apiKeyId: uuid("api_key_id"),
    // How the image came: `push` (a tarball of `ratel push`) or `ratel_build` (the source of the
    // repository at `git_commit`, built by Ratel with `docker build`).
    source: text("source").$type<VersionSource>().notNull().default("push"),
    // "uploading" | "uploaded" | "preparing" | "ready" | "failed" | "retired"
    status: text("status").notNull().default("uploading"),
    reason: text("reason"),
    // The name of the snapshot that holds the loaded image.
    imageRef: text("image_ref"),
    // The smoke check (`version.schema.json#/$defs/smoke`).
    smoke: jsonb("smoke").$type<SmokeResult>(),
    buildLog: text("build_log"),
    buildStartedAt: timestamp("build_started_at", { withTimezone: true }),
    buildHeartbeatAt: timestamp("build_heartbeat_at", { withTimezone: true }),
    buildFinishedAt: timestamp("build_finished_at", { withTimezone: true }),
    // SHA-256 of the run token of the smoke check, while it runs: its simulated tool calls use it.
    smokeTokenHash: text("smoke_token_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("sandbox_versions_project_created_idx").on(t.projectId, t.createdAt),
    index("sandbox_versions_sandbox_created_idx").on(t.sandboxId, t.createdAt),
    uniqueIndex("sandbox_versions_smoke_token_hash_idx").on(t.smokeTokenHash),
  ],
);

/**
 * The secrets of a project's sandboxes, at two levels: a row with no sandbox name is a project
 * secret, a row with one is a secret of that sandbox and wins over the project secret of the same
 * name. The value is sealed (`lib/platform/sealed-secrets.ts`) and bound to its level.
 */
export const sandboxSecrets = pgTable(
  "sandbox_secrets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // No foreign key: the name of a sandbox is what its pushes share.
    sandboxName: text("sandbox_name"),
    name: text("name").notNull(),
    sealedValue: text("sealed_value").notNull(),
    // The identity provider's user id.
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("sandbox_secrets_project_name_idx")
      .on(t.projectId, t.name)
      .where(sql`${t.sandboxName} is null`),
    uniqueIndex("sandbox_secrets_sandbox_name_idx")
      .on(t.projectId, t.sandboxName, t.name)
      .where(sql`${t.sandboxName} is not null`),
  ],
);

/** One run of a version in a new container of a run VM. */
export const sandboxRuns = pgTable(
  "sandbox_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    versionId: uuid("version_id")
      .notNull()
      .references(() => sandboxVersions.id, { onDelete: "cascade" }),
    // `run-request.schema.json`: what the container gets.
    runInput: jsonb("run_input").$type<RunRequest>().notNull(),
    // "queued" | "running" | "completed" | "failed" | "infra_error" | "timed_out"
    status: text("status").notNull().default("queued"),
    // The valid answer of the container (`run-response.schema.json`).
    response: jsonb("response").$type<RunResponse>(),
    // The contract error code, `infra_error`, `not_started`, `provider_refused` or `timeout`.
    errorCode: text("error_code"),
    // Why the run failed.
    reason: text("reason"),
    // The container logs, redacted, the end only.
    logs: text("logs"),
    durationMs: integer("duration_ms"),
    traceId: text("trace_id"),
    // The VM of the run. No foreign key: a VM row stays after the VM is deleted.
    vmId: uuid("vm_id"),
    // SHA-256 of the run token.
    tokenHash: text("token_hash").notNull(),
    // The reference of the VM at the provider.
    instanceRef: text("instance_ref"),
    timeoutS: integer("timeout_s").notNull(),
    // Who or what started it.
    requestedBy: text("requested_by").notNull(),
    // The prompt version the run gets for each prompt name, instead of the live one (RTL-2304):
    // `/v1/agent-config` serves it to this run's token only. Null: the live config.
    promptPins: jsonb("prompt_pins").$type<Record<string, string>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    // The agent answered and the run gave its place on the VM back: its container only stops. Null
    // for a run that holds its place to its end.
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    usageRecordedAt: timestamp("usage_recorded_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("sandbox_runs_token_hash_idx").on(t.tokenHash),
    index("sandbox_runs_project_created_idx").on(t.projectId, t.createdAt),
    index("sandbox_runs_version_created_idx").on(t.versionId, t.createdAt),
    // The active runs of a VM.
    index("sandbox_runs_vm_active_idx").on(t.vmId).where(sql`${t.status} in ('queued', 'running')`),
    // The sweep reads the runs that still have work; a finished run leaves the index.
    index("sandbox_runs_open_idx")
      .on(t.createdAt)
      .where(
        sql`${t.status} in ('queued', 'running') or (${t.startedAt} is not null and ${t.usageRecordedAt} is null)`,
      ),
  ],
);

/**
 * Each `/v1/agent-config` read of a run with its run token (#810): the prompts it served, with
 * their versions, or why it refused. A run with no read used its code fallback, or no agent
 * config. A fix test reads these to know which prompt version each run really ran with.
 */
export const sandboxRunConfigReads = pgTable(
  "sandbox_run_config_reads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => sandboxRuns.id, { onDelete: "cascade" }),
    ok: boolean("ok").notNull(),
    reason: text("reason"),
    // [{ name, version, versionId, pinned }]
    prompts: jsonb("prompts").$type<ConfigReadPrompt[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sandbox_run_config_reads_run_idx").on(t.runId, t.createdAt)],
);

/** One prompt that a config read served. `versionId` is set for a pinned version only. */
export type ConfigReadPrompt = {
  name: string;
  version: number;
  versionId: string | null;
  pinned: boolean;
};

/**
 * One run VM: it starts from the snapshot of a version, and the runs of that version use it while
 * it is warm. Its active runs are the queued and running runs that name it. It has no foreign key:
 * the sweep must still delete the VM of a deleted project. A deleted VM keeps its row for the
 * count of the VM starts of the day.
 */
export const sandboxVms = pgTable(
  "sandbox_vms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull(),
    versionId: uuid("version_id").notNull(),
    // Null while the VM starts.
    vmRef: text("vm_ref"),
    // "starting" | "ready" | "draining" | "deleted"
    state: text("state").notNull().default("starting"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // The provider did not start the VM: the row does not count in the VM start budgets.
    startFailed: boolean("start_failed").notNull().default(false),
  },
  (t) => [
    index("sandbox_vms_project_started_idx").on(t.projectId, t.startedAt),
    // The claim and the sweep read the VMs that are not deleted.
    index("sandbox_vms_live_idx").on(t.versionId, t.lastUsedAt).where(sql`${t.state} <> 'deleted'`),
  ],
);
