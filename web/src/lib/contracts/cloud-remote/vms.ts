import { z } from "zod";
import {
  CLOUD_REMOTE_LIMITS as L,
  opaqueIdSchema,
  textAtMost,
  timestampSchema,
  transferTargetSchema,
} from "./common";

/**
 * The VMs of the remote service: the `SandboxProvider` port (`views/sandboxes/ports`) on the wire.
 * Each VM and each snapshot belongs to one organization, the one of the key, and to one
 * `deploymentId` of the client: a list gives only those of the deployment.
 */

/** The id that the client gives its install, so that two installs of one organization stay apart. */
export const deploymentIdSchema = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/);

const labelsSchema = z
  .record(
    z.string().regex(new RegExp(`^[a-z0-9][a-z0-9._-]{0,${L.labelKeyChars - 1}}$`)),
    z.string().max(L.labelValueChars),
  )
  .refine((labels) => Object.keys(labels).length <= L.labels, {
    message: `At most ${L.labels} labels.`,
  });

/** A host name or a `*.` wildcard of one. Never an IP address. */
const egressHostSchema = z
  .string()
  .max(253)
  .regex(/^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);

export const vmStateSchema = z.enum(["starting", "running", "stopped", "gone"]);
export const vmPurposeSchema = z.enum(["prepare", "smoke", "run"]);

export const vmSchema = z.object({
  id: opaqueIdSchema,
  deploymentId: deploymentIdSchema,
  purpose: vmPurposeSchema,
  state: vmStateSchema,
  labels: labelsSchema,
  createdAt: timestampSchema,
  /** Cloud deletes the VM at this time, if the client does not. */
  expiresAt: timestampSchema,
});

export type Vm = z.infer<typeof vmSchema>;

/**
 * `POST /vms`. No secret goes in a VM through this call: the client writes its secrets as files.
 * Cloud adds no secret of its own to the VM.
 */
export const createVmRequestSchema = z.object({
  deploymentId: deploymentIdSchema,
  purpose: vmPurposeSchema,
  /** The snapshot to start from. Absent: the base image. */
  fromSnapshotId: opaqueIdSchema.optional(),
  ttlS: z.number().int().min(60).max(L.vmTtlS),
  labels: labelsSchema.default({}),
  network: z.object({
    inbound: z.enum(["open", "closed"]),
    outbound: z.discriminatedUnion("mode", [
      z.object({ mode: z.literal("open") }),
      z.object({ mode: z.literal("deny") }),
      z.object({
        mode: z.literal("allow"),
        allow: z.array(egressHostSchema).min(1).max(L.egressHosts),
      }),
    ]),
  }),
  /** False for smoke and run VMs: no snapshot of them can be saved. */
  keepSnapshots: z.boolean(),
});

export type CreateVmRequest = z.infer<typeof createVmRequestSchema>;

/** The answer of `POST /vms` (202) and `GET /vms/{id}`. The client waits for `running`. */
export const vmResponseSchema = z.object({ vm: vmSchema });

/** The query of `GET /vms`: the VMs of the deployment that have each label `key=value`. */
export const listVmsQuerySchema = z.object({
  deploymentId: deploymentIdSchema,
  label: z
    .array(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}=.{0,256}$/))
    .max(L.labels)
    .optional(),
});

/**
 * At most `listItems` (500). The quotas of an organization keep a deployment below that, so v1 has
 * no pages; a cursor would be a new optional field.
 */
export const listVmsResponseSchema = z.object({ vms: z.array(vmSchema).max(L.listItems) });

/**
 * `POST /vms/{id}/exec`. The command must hold no secret: Cloud keeps command lines. A command of
 * at most `syncExecS` seconds answers with its end; a longer one answers with a job.
 */
export const execRequestSchema = z.object({
  command: textAtMost(L.commandBytes).pipe(z.string().min(1)),
  timeoutS: z.number().int().min(1).max(L.execTimeoutS),
  stdin: textAtMost(L.stdinBytes).optional(),
});

export type ExecRequest = z.infer<typeof execRequestSchema>;

const execEndSchema = z.object({
  state: z.literal("done"),
  /** Null when the command did not end by itself. */
  exitCode: z.number().int().nullable(),
  stdout: textAtMost(L.outputBytes),
  stderr: textAtMost(L.outputBytes),
  timedOut: z.boolean(),
});

/** The answer of `POST /vms/{id}/exec` and of `GET /vms/{id}/jobs/{jobId}`. */
export const execResponseSchema = z.discriminatedUnion("state", [
  execEndSchema,
  z.object({ state: z.literal("running"), jobId: opaqueIdSchema }),
]);

export type ExecResponse = z.infer<typeof execResponseSchema>;

/** `PUT /vms/{id}/files`: a file of at most `inlineFileBytes`, under `/home/user` or `/tmp`. */
export const writeFileRequestSchema = z.object({
  path: z
    .string()
    .max(1024)
    .regex(/^\/(home\/user|tmp)\/[^\0]+$/)
    .refine((path) => !path.split("/").includes(".."), { message: "No '..' in a path." }),
  /** The bytes, in base64. */
  content: z
    .string()
    .max(Math.ceil(L.inlineFileBytes / 3) * 4)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/),
});

/** `POST /vms/{id}/uploads`: a file larger than `inlineFileBytes` goes to an upload target. */
export const createUploadRequestSchema = z.object({
  path: writeFileRequestSchema.shape.path,
  bytes: z.number().int().min(1).max(L.uploadFileBytes),
});

/** The client PUTs the bytes to `target`, with no Ratel key. The file is in the VM when it ends. */
export const createUploadResponseSchema = z.object({ target: transferTargetSchema });

export const snapshotStateSchema = z.enum(["saving", "ready", "failed"]);

export const snapshotSchema = z.object({
  id: opaqueIdSchema,
  deploymentId: deploymentIdSchema,
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  state: snapshotStateSchema,
  createdAt: timestampSchema,
});

export type Snapshot = z.infer<typeof snapshotSchema>;

/** `POST /vms/{id}/snapshot`: the VM must have `keepSnapshots`. The client waits for `ready`. */
export const snapshotVmRequestSchema = z.object({ name: snapshotSchema.shape.name });

/** The answer of `POST /vms/{id}/snapshot` (202) and `GET /snapshots/{id}`. */
export const snapshotResponseSchema = z.object({ snapshot: snapshotSchema });

export const listSnapshotsQuerySchema = z.object({ deploymentId: deploymentIdSchema });

/** At most `listItems` (500), as `listVmsResponseSchema`: no pages in v1. */
export const listSnapshotsResponseSchema = z.object({
  snapshots: z.array(snapshotSchema).max(L.listItems),
});
