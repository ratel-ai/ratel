/**
 * The builder of a code agent's simulated sandbox (ADR-0004): one build step of the core job
 * `repository_sandbox_build`. The edition supplies the builder, its model and its model key; a
 * build pushes one sandbox version with the push key it is lent. The core keeps the state machine,
 * the trace gate, the limits, the daily budget `repo_builder`, the push key, the replay and the
 * Slack message. Absent (the open-source edition), simulated sandboxes are off: the console offers
 * only the image path and a simulated build is refused with `builder_unavailable`. An open-source
 * install with a Ratel Cloud key may get Ratel Cloud's builder for a project that turned it on
 * (`lib/adapters/oss/remote-sandbox-builder.ts`).
 */
export type SandboxBuilderPort = {
  /**
   * The tools of {@link SandboxBuildTools} that the builder uses. Absent: all of them. With
   * `vm: false` the core lends no VM and needs no sandbox provider for the build. With
   * `pushKey: false` the core makes no push key: the builder pushes with `tools.pushVersion`.
   * A builder that runs elsewhere (Ratel Cloud's builder, for an open-source install) uses
   * neither.
   */
  uses?: SandboxBuilderUses;
  /**
   * Builds the simulated sandbox of one code agent within `request.limits`, and pushes its version
   * with `tools.pushKey()` or `tools.pushVersion`. A build that cannot work ends `failed`; it
   * throws only on a fault of its own, which the core records as an error of the build.
   */
  build(request: SandboxBuildRequest, tools: SandboxBuildTools): Promise<SandboxBuildResult>;
};

export type SandboxBuilderUses = { vm: boolean; pushKey: boolean };

/** What one build is about: plain data only. */
export type SandboxBuildRequest = {
  buildId: string;
  projectId: string;
  organizationId: string;
  /** The code agent's facts, as Ratel detected them in its repository. */
  agent: SandboxBuildAgent;
  /** The commit of the repository the build is of (40 hex characters). */
  commitSha: string;
  /** Up to 20 real traces of the agent, newest first, redacted. */
  cases: SandboxBuildCase[];
  /** The build stops at `usd` of spend or after `minutes`, with `over_budget` or `timed_out`. */
  limits: { usd: number; minutes: number };
  /** The names of the agent's tools: tool notes of another name are dropped. */
  toolNames: string[];
  /** The address of Ratel's API as a VM of the build reaches it, for `ratel push`. */
  ratelApiUrl: string;
  /**
   * The sandbox name the version must have in its `ratel.yaml`. The core sets this name on a
   * version pushed with `tools.pushVersion`. A version pushed with the key under another name fails
   * the build when the name is not the code agent's. Absent from an older core.
   */
  sandboxName?: string;
};

export type SandboxBuildAgent = {
  name: string;
  /** The agent's folder in the repository; "" for the root. */
  folder: string;
  language: string;
  entryPoint: string;
  framework: string;
  model: string | null;
  prompts: Array<{ name: string; text: string }>;
  tools: Array<{ name: string; description: string | null; schema: unknown; kind: string }>;
};

/** One real trace of the agent, redacted: its input, its tool calls in order and its output. */
export type SandboxBuildCase = {
  traceId: string;
  input: unknown;
  toolCalls: Array<{ name: string; args: unknown; result: unknown }>;
  output: unknown;
};

/**
 * What the core lends one build. Each loan ends when `build` returns: the core deletes each VM the
 * build started and revokes the push key, in every case.
 */
export type SandboxBuildTools = {
  /** The repository at the commit: a gzip tar with one leading folder, as GitHub gives it. */
  readRepository(): Promise<Uint8Array>;
  vm: SandboxBuildVm;
  /**
   * A project API key that may push sandbox versions of this project only, made for this build.
   * It is a secret: never put it on a command line, in a file of a snapshot or in the log.
   */
  pushKey(): Promise<string>;
  /**
   * Pushes one sandbox version of this project in the process of the core, with no key and no
   * HTTP request: the push pipeline of the core takes the parsed `ratel.yaml` and the image
   * tarball (a gzip of `docker save`), checks its SHA-256 and size, and builds its image. The
   * version is the version of this build. Optional: absent in a core that does not lend it.
   */
  pushVersion?(version: SandboxPushedVersion): Promise<{ versionId: string }>;
};

/** A version that a builder pushes with `tools.pushVersion`. */
export type SandboxPushedVersion = {
  /** The `ratel.yaml` of the version, as JSON. */
  config: Record<string, unknown>;
  bundle: { sha256: string; bytes: number };
  /** The image tarball: exactly `bundle.bytes` bytes with the SHA-256 `bundle.sha256`. */
  body: AsyncIterable<Uint8Array>;
};

/**
 * The VMs of a build: a narrow view of the core's sandbox provider. A VM starts with no inbound
 * access and no snapshot is ever kept of it.
 */
export type SandboxBuildVm = {
  /**
   * Starts one VM that may reach only `egress` and Ratel's API. It ends by itself after `ttlS`
   * (at most the build's time limit and 30 minutes) if nothing deletes it.
   */
  start(request: { egress: readonly string[]; ttlS: number }): Promise<{ vmRef: string }>;
  /** Writes a file under `/home/user` or `/tmp`. */
  writeFile(vmRef: string, file: { path: string; body: Uint8Array }): Promise<void>;
  /** Runs one shell command and waits for its end. The command must hold no secret. */
  exec(
    vmRef: string,
    request: { command: string; timeoutS: number; stdin?: string },
  ): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }>;
  delete(vmRef: string): Promise<void>;
};

/**
 * How the build step ended. `succeeded`: the builder ended well (the core then checks that it
 * pushed a version); `failed`: it ended with an error; `over_budget`: it reached `limits.usd`;
 * `timed_out`: it reached `limits.minutes`.
 */
export type SandboxBuildStatus = "succeeded" | "failed" | "over_budget" | "timed_out";

export const SANDBOX_BUILD_STATUSES: readonly SandboxBuildStatus[] = [
  "succeeded",
  "failed",
  "over_budget",
  "timed_out",
];

export type SandboxBuildResult = {
  status: SandboxBuildStatus;
  /** Why it did not succeed, in one sentence for a person; the core adds it to the log. */
  reason?: string;
  /** The end of the builder's output, for a person. The core stores its end and removes the push key. */
  log: string;
  /** What the build's model calls cost in USD; Ratel pays it within the daily budget. */
  spendUsd: number;
  /** What answers each of the agent's tools in the pushed version. */
  toolNotes: SandboxToolNote[];
  /**
   * Set when the service that builds refused the build for its organization: `service_off` (it
   * does not build for it now) or `quota_exceeded` (a quota of the organization is reached). The
   * status is then `failed`, and the core gives the build a reason of its own for it.
   */
  refused?: SandboxBuildRefusal;
};

export type SandboxBuildRefusal = "service_off" | "quota_exceeded";

/**
 * `source` is what answers the tool in the sandbox: `code` (a simulator in code), `recorded`
 * (recorded calls through the simulate route) or `generated` (the simulator model through it).
 */
export type SandboxToolNote = { name: string; source: SandboxToolSource; notes: string };
export type SandboxToolSource = "code" | "recorded" | "generated";
