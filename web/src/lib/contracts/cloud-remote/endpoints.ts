import type { z } from "zod";
import { accountResponseSchema } from "./account";
import {
  buildResponseSchema,
  createBuildRequestSchema,
  createBuildResponseSchema,
  startBuildRequestSchema,
} from "./builds";
import { CLOUD_REMOTE_BASE_PATH, type CLOUD_REMOTE_LIMITS, CLOUD_VMS_SCOPE } from "./common";
import { simulateRequestSchema, simulateResponseSchema } from "./simulate";
import {
  createUploadRequestSchema,
  createUploadResponseSchema,
  createVmRequestSchema,
  execRequestSchema,
  execResponseSchema,
  listSnapshotsQuerySchema,
  listSnapshotsResponseSchema,
  listVmsQuerySchema,
  listVmsResponseSchema,
  snapshotResponseSchema,
  snapshotVmRequestSchema,
  vmResponseSchema,
  writeFileRequestSchema,
} from "./vms";

/**
 * Each endpoint of the remote service, under {@link CLOUD_REMOTE_BASE_PATH}, with bearer auth by a
 * Ratel Cloud API key. The client and the Cloud routes both read this table, and the vectors
 * (`vectors/`) pin each schema of it. A `{name}` in a path is an opaque id.
 */
export type CloudRemoteEndpoint = {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  /** The scope that the key must have; null: any key of the organization. */
  scope: string | null;
  /**
   * True: the request must have an `Idempotency-Key` header. Cloud keeps a key 24 hours, for each
   * organization. The same key and the same body give the first answer again (only a 2xx is
   * kept). The same key with another body, or while the first request still runs, gets `invalid`.
   */
  idempotent: boolean;
  /** The status of a success. */
  status: 200 | 202 | 204;
  body?: z.ZodType;
  query?: z.ZodType;
  /** Null for a 204. */
  response: z.ZodType | null;
  /** The size limits that this endpoint checks. */
  limits: ReadonlyArray<keyof typeof CLOUD_REMOTE_LIMITS>;
};

const VMS = CLOUD_VMS_SCOPE;
const BUILDS = "cloud:builds";
const SIMULATE = "cloud:simulate";

export const CLOUD_REMOTE_ENDPOINTS = {
  createVm: {
    method: "POST",
    path: "/vms",
    scope: VMS,
    idempotent: true,
    status: 202,
    body: createVmRequestSchema,
    response: vmResponseSchema,
    limits: [
      "requestBodyBytes",
      "vmTtlS",
      "labels",
      "labelKeyChars",
      "labelValueChars",
      "egressHosts",
    ],
  },
  getVm: {
    method: "GET",
    path: "/vms/{vmId}",
    scope: VMS,
    idempotent: false,
    status: 200,
    response: vmResponseSchema,
    limits: [],
  },
  listVms: {
    method: "GET",
    path: "/vms",
    scope: VMS,
    idempotent: false,
    status: 200,
    query: listVmsQuerySchema,
    response: listVmsResponseSchema,
    limits: ["listItems", "labels"],
  },
  execVm: {
    method: "POST",
    path: "/vms/{vmId}/exec",
    scope: VMS,
    idempotent: true,
    status: 200,
    body: execRequestSchema,
    response: execResponseSchema,
    limits: [
      "requestBodyBytes",
      "commandBytes",
      "stdinBytes",
      "outputBytes",
      "execTimeoutS",
      "syncExecS",
    ],
  },
  getJob: {
    method: "GET",
    path: "/vms/{vmId}/jobs/{jobId}",
    scope: VMS,
    idempotent: false,
    status: 200,
    response: execResponseSchema,
    limits: ["outputBytes"],
  },
  writeFile: {
    method: "PUT",
    path: "/vms/{vmId}/files",
    scope: VMS,
    idempotent: false,
    status: 204,
    body: writeFileRequestSchema,
    response: null,
    limits: ["inlineFileBytes"],
  },
  createUpload: {
    method: "POST",
    path: "/vms/{vmId}/uploads",
    scope: VMS,
    idempotent: true,
    status: 200,
    body: createUploadRequestSchema,
    response: createUploadResponseSchema,
    limits: ["requestBodyBytes", "uploadFileBytes"],
  },
  snapshotVm: {
    method: "POST",
    path: "/vms/{vmId}/snapshot",
    scope: VMS,
    idempotent: true,
    status: 202,
    body: snapshotVmRequestSchema,
    response: snapshotResponseSchema,
    limits: ["requestBodyBytes"],
  },
  deleteVm: {
    method: "DELETE",
    path: "/vms/{vmId}",
    scope: VMS,
    idempotent: false,
    status: 204,
    response: null,
    limits: [],
  },
  getSnapshot: {
    method: "GET",
    path: "/snapshots/{snapshotId}",
    scope: VMS,
    idempotent: false,
    status: 200,
    response: snapshotResponseSchema,
    limits: [],
  },
  listSnapshots: {
    method: "GET",
    path: "/snapshots",
    scope: VMS,
    idempotent: false,
    status: 200,
    query: listSnapshotsQuerySchema,
    response: listSnapshotsResponseSchema,
    limits: ["listItems"],
  },
  deleteSnapshot: {
    method: "DELETE",
    path: "/snapshots/{snapshotId}",
    scope: VMS,
    idempotent: false,
    status: 204,
    response: null,
    limits: [],
  },
  createBuild: {
    method: "POST",
    path: "/builds",
    scope: BUILDS,
    idempotent: true,
    status: 200,
    body: createBuildRequestSchema,
    response: createBuildResponseSchema,
    limits: ["requestBodyBytes", "repositoryBytes", "casesBytes", "buildCases"],
  },
  startBuild: {
    method: "POST",
    path: "/builds/{buildId}/start",
    scope: BUILDS,
    idempotent: true,
    status: 202,
    body: startBuildRequestSchema,
    response: buildResponseSchema,
    limits: ["requestBodyBytes", "buildMinutes", "buildUsd"],
  },
  getBuild: {
    method: "GET",
    path: "/builds/{buildId}",
    scope: BUILDS,
    idempotent: false,
    status: 200,
    response: buildResponseSchema,
    limits: ["buildLogTailBytes"],
  },
  cancelBuild: {
    method: "DELETE",
    path: "/builds/{buildId}",
    scope: BUILDS,
    idempotent: false,
    status: 204,
    response: null,
    limits: [],
  },
  simulate: {
    method: "POST",
    path: "/simulate",
    scope: SIMULATE,
    idempotent: true,
    status: 200,
    body: simulateRequestSchema,
    response: simulateResponseSchema,
    limits: ["requestBodyBytes", "simulateValueBytes", "simulateExamples", "simulateResultBytes"],
  },
  getAccount: {
    method: "GET",
    path: "/account",
    scope: null,
    idempotent: false,
    status: 200,
    response: accountResponseSchema,
    limits: [],
  },
} as const satisfies Record<string, CloudRemoteEndpoint>;

export type CloudRemoteEndpointName = keyof typeof CLOUD_REMOTE_ENDPOINTS;

/** The full path of an endpoint, with each `{name}` filled by an id (URL-encoded). */
export function cloudRemotePath(
  name: CloudRemoteEndpointName,
  ids: Readonly<Record<string, string>> = {},
): string {
  const template = CLOUD_REMOTE_ENDPOINTS[name].path;
  const filled = template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const id = ids[key];
    if (id === undefined) throw new Error(`The path of ${name} needs ${key}.`);
    return encodeURIComponent(id);
  });
  return `${CLOUD_REMOTE_BASE_PATH}${filled}`;
}
