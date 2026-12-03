import { z } from "zod";
import {
  jsonAtMost,
  CLOUD_REMOTE_LIMITS as L,
  opaqueIdSchema,
  sha256Schema,
  textAtMost,
  timestampSchema,
  transferTargetSchema,
} from "./common";

/**
 * The builds of the remote service: the `SandboxBuilderPort` (`contracts/sandbox-builder.ts`) on
 * the wire. Cloud never calls the install back: the client uploads the repository and the cases,
 * starts the build, polls it, and downloads the bundle to push it to its own console.
 */

/** `POST /builds`: the sizes of the two uploads. */
export const createBuildRequestSchema = z.object({
  repositoryBytes: z.number().int().min(1).max(L.repositoryBytes),
  casesBytes: z.number().int().min(1).max(L.casesBytes),
});

/**
 * The client PUTs the repository (a gzip tar with one leading folder) to `uploads.repository`, and
 * the cases (a JSON array of {@link buildCaseSchema}) to `uploads.cases`, then starts the build.
 */
export const createBuildResponseSchema = z.object({
  build: z.object({ id: opaqueIdSchema }),
  uploads: z.object({ repository: transferTargetSchema, cases: transferTargetSchema }),
});

/** One redacted trace of the agent, as the cases upload holds it. */
export const buildCaseSchema = z.object({
  traceId: z.string().min(1).max(128),
  input: z.unknown(),
  toolCalls: z.array(z.object({ name: z.string(), args: z.unknown(), result: z.unknown() })),
  output: z.unknown(),
});

export const buildCasesSchema = z.array(buildCaseSchema).max(L.buildCases);

/** `POST /builds/{id}/start`: the facts of the agent and the limits of the build. */
export const startBuildRequestSchema = z.object({
  agent: z.object({
    name: z.string().min(1).max(200),
    folder: z.string().max(1024),
    language: z.string().min(1).max(64),
    entryPoint: z.string().min(1).max(1024),
    framework: z.string().max(128),
    model: z.string().max(200).nullable(),
    prompts: z.array(z.object({ name: z.string().max(200), text: textAtMost(64 * 1024) })).max(50),
    tools: z
      .array(
        z.object({
          name: z.string().min(1).max(200),
          description: z.string().max(8192).nullable(),
          schema: jsonAtMost(64 * 1024),
          kind: z.string().max(64),
        }),
      )
      .max(200),
  }),
  commitSha: z.string().regex(/^[a-f0-9]{40}$/),
  toolNames: z.array(z.string().min(1).max(200)).max(200),
  limits: z.object({
    usd: z.number().positive().max(L.buildUsd),
    minutes: z.number().int().min(1).max(L.buildMinutes),
  }),
});

export type StartBuildRequest = z.infer<typeof startBuildRequestSchema>;

export const buildStateSchema = z.enum([
  "awaiting_upload",
  "queued",
  "running",
  "succeeded",
  "failed",
  "over_budget",
  "timed_out",
  "canceled",
]);

export const buildSchema = z.object({
  id: opaqueIdSchema,
  state: buildStateSchema,
  /** Why it did not succeed, in one sentence for a person. */
  reason: z.string().max(1000).optional(),
  /** The end of the builder's output. */
  logTail: textAtMost(L.buildLogTailBytes),
  spendUsd: z.number().nonnegative(),
  toolNotes: z.array(
    z.object({
      name: z.string(),
      source: z.enum(["code", "recorded", "generated"]),
      notes: z.string().max(8192),
    }),
  ),
  createdAt: timestampSchema,
  /** When `succeeded`: the bundle to download and push as a sandbox version. */
  bundle: z
    .object({
      download: transferTargetSchema,
      sha256: sha256Schema,
      bytes: z.number().int().min(1).max(L.uploadFileBytes),
      /** The `ratel.yaml` of the version, as JSON. */
      config: z.record(z.string(), z.unknown()),
    })
    .optional(),
});

export type Build = z.infer<typeof buildSchema>;

/** The answer of `POST /builds/{id}/start` (202) and `GET /builds/{id}`. */
export const buildResponseSchema = z.object({ build: buildSchema });
