import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import type { z } from "zod";
import {
  buildCasesSchema,
  CLOUD_REMOTE_BASE_PATH,
  CLOUD_REMOTE_ENDPOINTS,
  CLOUD_REMOTE_ERROR_STATUS,
  type CloudRemoteEndpointName,
  type CloudRemoteErrorCode,
  cloudRemoteErrorSchema,
  consoleUserAgentSchema,
  idempotencyKeySchema,
} from "@/lib/contracts/cloud-remote";
import type { ExecResult } from "../ports/sandbox-provider";
import { runFakeShell } from "./fake-shell";

/**
 * A local HTTP server that answers like the Ratel Cloud remote service (the VMs, the builds,
 * `simulate` and `account`), with its state in memory. It checks each request (key, User-Agent,
 * Idempotency-Key, body, query) and each of its own answers against the contract schemas, and
 * records each problem in `violations`. Upload and download targets are on
 * `https://uploads.ratel-cloud.test`: `fetch` sends them to this server, and sends every other
 * host to the network as usual. `services` says which services are on (`service_off` otherwise).
 */
export type FakeRatelCloudServer = {
  /** The base URL, e.g. `http://127.0.0.1:1234`. */
  url: string;
  /** The key that the server takes. */
  apiKey: string;
  /** A fetch that sends the upload host to this server. */
  fetch: typeof fetch;
  /** Every request, in order, the uploads included. */
  requests: RecordedRequest[];
  /** Each request or answer that does not match the contract. A test expects none. */
  violations: string[];
  vms: Map<string, FakeVm>;
  snapshots: Map<string, FakeSnapshot>;
  /** An answer for a request instead of the normal one; undefined keeps the normal one. */
  intercept: (request: RecordedRequest) => Answer | undefined;
  /** GET polls before a new VM is running. */
  pollsUntilRunning: number;
  /** GET polls before a saved snapshot is ready. */
  pollsUntilSaved: number;
  /** GET polls of a job before its end. */
  pollsUntilJobDone: number;
  /** The services that are on. Default: only `vms`. */
  services: { vms: boolean; builds: boolean; simulate: boolean };
  builds: Map<string, FakeBuild>;
  /** How a started build ends. Default: `succeeded` with a small bundle. */
  buildOutcome: FakeBuildOutcome;
  /** `GET /builds/{id}` polls of a started build before its end. */
  pollsUntilBuilt: number;
  /** The answer of `POST /simulate`. Default: `{ ok: true }` for 0.002 USD. */
  simulateAnswer: (request: Record<string, unknown>) => Answer;
  close(): Promise<void>;
};

export type FakeBuild = {
  id: string;
  state:
    | "awaiting_upload"
    | "queued"
    | "running"
    | "succeeded"
    | "failed"
    | "over_budget"
    | "timed_out"
    | "canceled";
  repositoryBytes: number;
  casesBytes: number;
  /** The uploaded files, while the build keeps them. */
  repository: Buffer | null;
  cases: Buffer | null;
  /** The body of `POST /builds/{id}/start`. */
  start: Record<string, unknown> | null;
  polls: number;
  createdAt: string;
  /** True once `DELETE /builds/{id}` deleted its objects. */
  purged: boolean;
};

export type FakeBuildOutcome = {
  state: "succeeded" | "failed" | "over_budget" | "timed_out";
  reason?: string;
  logTail: string;
  spendUsd: number;
  toolNotes: Array<{ name: string; source: "code" | "recorded" | "generated"; notes: string }>;
  /** The bundle of a `succeeded` build and its `ratel.yaml`. */
  bundle: Buffer;
  config: Record<string, unknown>;
};

/** The bundle a fake build makes: a small gzip, as `docker save` piped to gzip would be. */
export const FAKE_BUNDLE = gzipSync(Buffer.from("fake docker save of the simulated sandbox"));

export type RecordedRequest = {
  method: string;
  /** The path under the host, e.g. `/api/cloud/v1/vms` or `/upload/<token>`. */
  path: string;
  host: string;
  /** The endpoint that the path names; null for an upload or an unknown path. */
  endpoint: CloudRemoteEndpointName | null;
  query: URLSearchParams;
  headers: IncomingMessage["headers"];
  body: Buffer;
  json: Record<string, unknown> | null;
};

export type Answer = {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Bytes to send as they are: a download. */
  raw?: Buffer;
};

export type FakeVm = {
  id: string;
  deploymentId: string;
  purpose: string;
  state: "starting" | "running" | "stopped" | "gone";
  polls: number;
  labels: Record<string, string>;
  keepSnapshots: boolean;
  createdAt: string;
  expiresAt: string;
  files: Map<string, Buffer>;
};

export type FakeSnapshot = {
  id: string;
  deploymentId: string;
  name: string;
  state: "saving" | "ready" | "failed";
  polls: number;
  createdAt: string;
  files: Map<string, Buffer>;
};

export const FAKE_UPLOAD_HOST = "uploads.ratel-cloud.test";

type Job = { result: ExecResult; polls: number };

type BuildUpload = { buildId: string; file: "repository" | "cases"; bytes: number };

const BUILD_END_STATES = new Set(["succeeded", "failed", "over_budget", "timed_out", "canceled"]);

export async function startFakeRatelCloudServer(
  apiKey = "rck_fake_key_5512",
): Promise<FakeRatelCloudServer> {
  const uploads = new Map<string, { vmId: string; path: string; bytes: number }>();
  const buildUploads = new Map<string, BuildUpload>();
  const downloads = new Map<string, Buffer>();
  const jobs = new Map<string, Job>();
  let next = 0;
  const id = (prefix: string) => `${prefix}_${(next++).toString().padStart(8, "0")}`;
  const fake: FakeRatelCloudServer = {
    url: "",
    apiKey,
    fetch,
    requests: [],
    violations: [],
    vms: new Map(),
    snapshots: new Map(),
    intercept: () => undefined,
    pollsUntilRunning: 1,
    pollsUntilSaved: 1,
    pollsUntilJobDone: 1,
    services: { vms: true, builds: false, simulate: false },
    builds: new Map(),
    buildOutcome: {
      state: "succeeded",
      logTail: "fake builder: built\n",
      spendUsd: 1.25,
      toolNotes: [{ name: "lookup_order", source: "generated", notes: "Answers from examples." }],
      bundle: FAKE_BUNDLE,
      config: { name: "support" },
    },
    pollsUntilBuilt: 2,
    simulateAnswer: () => ({
      status: 200,
      body: { result: { ok: true }, usage: { usd: 0.002, inputTokens: 120, outputTokens: 30 } },
    }),
    close: async () => {},
  };

  const transfer = (
    kind: "upload" | "download",
    token: string,
    method: "PUT" | "GET",
    minutes: number,
  ) => ({
    url: `https://${FAKE_UPLOAD_HOST}/${kind}/${token}?sig=${randomBytes(4).toString("hex")}`,
    method,
    headers: method === "PUT" ? { "content-type": "application/octet-stream" } : {},
    expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
  });

  const buildView = (build: FakeBuild) => {
    const outcome = fake.buildOutcome;
    const ended = build.state === outcome.state && BUILD_END_STATES.has(build.state);
    let bundle: Record<string, unknown> | undefined;
    if (build.state === "succeeded" && !build.purged) {
      const token = randomBytes(8).toString("hex");
      downloads.set(token, outcome.bundle);
      bundle = {
        download: transfer("download", token, "GET", 15),
        sha256: createHash("sha256").update(outcome.bundle).digest("hex"),
        bytes: outcome.bundle.length,
        config: outcome.config,
      };
    }
    return {
      id: build.id,
      state: build.state,
      ...(ended && outcome.reason ? { reason: outcome.reason } : {}),
      ...(build.state === "canceled" ? { reason: "The client canceled the build." } : {}),
      logTail: ended ? outcome.logTail : "",
      spendUsd: ended ? outcome.spendUsd : 0,
      toolNotes: ended ? outcome.toolNotes : [],
      createdAt: build.createdAt,
      ...(bundle ? { bundle } : {}),
    };
  };

  const ownBuild = (ids: Record<string, string>) => fake.builds.get(ids.buildId ?? "");

  const handlers: Record<CloudRemoteEndpointName, (input: Input) => Answer> = {
    createVm: ({ body }) => {
      const from = body.fromSnapshotId ? fake.snapshots.get(String(body.fromSnapshotId)) : null;
      if (body.fromSnapshotId && from?.state !== "ready") return fail("not_found");
      const now = Date.now();
      const vm: FakeVm = {
        id: id("vm"),
        deploymentId: String(body.deploymentId),
        purpose: String(body.purpose),
        state: "starting",
        polls: 0,
        labels: { ...(body.labels as Record<string, string>) },
        keepSnapshots: Boolean(body.keepSnapshots),
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + Number(body.ttlS) * 1000).toISOString(),
        files: new Map(from?.files ?? []),
      };
      fake.vms.set(vm.id, vm);
      return { status: 202, body: { vm: vmView(vm) } };
    },
    getVm: ({ vm }) => {
      if (!vm) return fail("not_found");
      vm.polls += 1;
      if (vm.state === "starting" && vm.polls >= fake.pollsUntilRunning) vm.state = "running";
      return { status: 200, body: { vm: vmView(vm) } };
    },
    listVms: ({ query }) => {
      const wanted = query.getAll("label").map((label) => {
        const at = label.indexOf("=");
        return [label.slice(0, at), label.slice(at + 1)] as const;
      });
      const vms = [...fake.vms.values()].filter(
        (vm) =>
          vm.deploymentId === query.get("deploymentId") &&
          wanted.every(([key, value]) => vm.labels[key] === value),
      );
      return { status: 200, body: { vms: vms.map(vmView) } };
    },
    execVm: ({ vm, body }) => {
      if (!vm) return fail("not_found");
      if (vm.state !== "running") return fail("invalid");
      const timeoutS = Number(body.timeoutS);
      const result = runFakeShell(
        String(body.command),
        vm.files,
        timeoutS,
        typeof body.stdin === "string" ? body.stdin : "",
      );
      if (timeoutS <= 240) return { status: 200, body: { state: "done", ...result } };
      const jobId = id("job");
      jobs.set(`${vm.id}/${jobId}`, { result, polls: 0 });
      return { status: 200, body: { state: "running", jobId } };
    },
    getJob: ({ vm, ids }) => {
      const job = vm && jobs.get(`${vm.id}/${ids.jobId}`);
      if (!job) return fail("not_found");
      job.polls += 1;
      if (job.polls < fake.pollsUntilJobDone)
        return { status: 200, body: { state: "running", jobId: ids.jobId } };
      return { status: 200, body: { state: "done", ...job.result } };
    },
    writeFile: ({ vm, body }) => {
      if (!vm) return fail("not_found");
      vm.files.set(String(body.path), Buffer.from(String(body.content), "base64"));
      return { status: 204 };
    },
    createUpload: ({ vm, body }) => {
      if (!vm) return fail("not_found");
      const token = randomBytes(8).toString("hex");
      uploads.set(token, { vmId: vm.id, path: String(body.path), bytes: Number(body.bytes) });
      const target = {
        url: `https://${FAKE_UPLOAD_HOST}/upload/${token}?sig=${randomBytes(4).toString("hex")}`,
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      };
      return { status: 200, body: { target } };
    },
    snapshotVm: ({ vm, body }) => {
      if (!vm) return fail("not_found");
      if (!vm.keepSnapshots) return fail("invalid");
      const snapshot: FakeSnapshot = {
        id: id("snap"),
        deploymentId: vm.deploymentId,
        name: String(body.name),
        state: "saving",
        polls: 0,
        createdAt: new Date().toISOString(),
        files: new Map(vm.files),
      };
      fake.snapshots.set(snapshot.id, snapshot);
      return { status: 202, body: { snapshot: snapshotView(snapshot) } };
    },
    deleteVm: ({ vm }) => {
      if (!vm) return fail("not_found");
      fake.vms.delete(vm.id);
      return { status: 204 };
    },
    getSnapshot: ({ ids }) => {
      const snapshot = fake.snapshots.get(ids.snapshotId ?? "");
      if (!snapshot) return fail("not_found");
      snapshot.polls += 1;
      if (snapshot.state === "saving" && snapshot.polls >= fake.pollsUntilSaved)
        snapshot.state = "ready";
      return { status: 200, body: { snapshot: snapshotView(snapshot) } };
    },
    listSnapshots: ({ query }) => {
      const snapshots = [...fake.snapshots.values()].filter(
        (snapshot) => snapshot.deploymentId === query.get("deploymentId"),
      );
      return { status: 200, body: { snapshots: snapshots.map(snapshotView) } };
    },
    deleteSnapshot: ({ ids }) => {
      if (!fake.snapshots.delete(ids.snapshotId ?? "")) return fail("not_found");
      return { status: 204 };
    },
    getAccount: () => ({
      status: 200,
      body: {
        organization: { name: "Acme" },
        services: { ...fake.services },
        quotas: [{ name: "concurrent_vms", max: 4, used: fake.vms.size, resetsAt: null }],
      },
    }),
    createBuild: ({ body }) => {
      if (!fake.services.builds) return fail("service_off");
      const build: FakeBuild = {
        id: id("bld"),
        state: "awaiting_upload",
        repositoryBytes: Number(body.repositoryBytes),
        casesBytes: Number(body.casesBytes),
        repository: null,
        cases: null,
        start: null,
        polls: 0,
        createdAt: new Date().toISOString(),
        purged: false,
      };
      fake.builds.set(build.id, build);
      const target = (file: BuildUpload["file"], bytes: number) => {
        const token = randomBytes(8).toString("hex");
        buildUploads.set(token, { buildId: build.id, file, bytes });
        return transfer("upload", token, "PUT", 30);
      };
      return {
        status: 200,
        body: {
          build: { id: build.id },
          uploads: {
            repository: target("repository", build.repositoryBytes),
            cases: target("cases", build.casesBytes),
          },
        },
      };
    },
    startBuild: ({ ids, body }) => {
      if (!fake.services.builds) return fail("service_off");
      const build = ownBuild(ids);
      if (!build) return fail("not_found");
      if (build.state !== "awaiting_upload" || !build.repository || !build.cases)
        return fail("invalid");
      let cases: unknown;
      try {
        cases = JSON.parse(build.cases.toString("utf8"));
      } catch {
        return fail("invalid");
      }
      if (!buildCasesSchema.safeParse(cases).success) return fail("invalid");
      build.state = "queued";
      build.start = body;
      return { status: 202, body: { build: buildView(build) } };
    },
    getBuild: ({ ids }) => {
      const build = ownBuild(ids);
      if (!build) return fail("not_found");
      if (build.state === "queued" || build.state === "running") {
        build.polls += 1;
        build.state = build.polls >= fake.pollsUntilBuilt ? fake.buildOutcome.state : "running";
      }
      return { status: 200, body: { build: buildView(build) } };
    },
    cancelBuild: ({ ids }) => {
      const build = ownBuild(ids);
      if (!build) return fail("not_found");
      if (!BUILD_END_STATES.has(build.state)) build.state = "canceled";
      build.repository = null;
      build.cases = null;
      build.purged = true;
      return { status: 204 };
    },
    simulate: ({ body }) => {
      if (!fake.services.simulate) return fail("service_off");
      return fake.simulateAnswer(body);
    },
  };

  const route = (request: RecordedRequest): Answer => {
    if (request.host === FAKE_UPLOAD_HOST) return upload(request);
    const matched = matchEndpoint(request.method, request.path);
    if (!matched) return fail("not_found");
    request.endpoint = matched.name;
    const endpoint: EndpointShape = CLOUD_REMOTE_ENDPOINTS[matched.name];
    const problems = requestProblems(endpoint, request, fake.apiKey);
    if (problems.auth) return fail("unauthorized");
    for (const problem of problems.contract) fake.violations.push(`${matched.name}: ${problem}`);
    if (problems.contract.length > 0) return fail("invalid");
    const handler = handlers[matched.name];
    const vm = matched.ids.vmId ? fake.vms.get(matched.ids.vmId) : undefined;
    const body = (problems.body ?? {}) as Record<string, unknown>;
    return handler({ ids: matched.ids, vm, body, query: request.query });
  };

  const upload = (request: RecordedRequest): Answer => {
    const [, kind, token = ""] = request.path.split("/");
    if (kind === "download") {
      const bundle = downloads.get(token);
      if (request.method !== "GET" || !bundle) return { status: 404 };
      return { status: 200, raw: bundle };
    }
    const forBuild = buildUploads.get(token);
    if (forBuild) return buildUpload(request, token, forBuild);
    const target = uploads.get(token);
    const vm = target && fake.vms.get(target.vmId);
    if (request.method !== "PUT" || !target || !vm) return { status: 404 };
    if (request.body.length !== target.bytes) return { status: 400 };
    vm.files.set(target.path, request.body);
    uploads.delete(token);
    return { status: 200 };
  };

  const buildUpload = (request: RecordedRequest, token: string, target: BuildUpload): Answer => {
    const build = fake.builds.get(target.buildId);
    if (request.method !== "PUT" || !build || build.state !== "awaiting_upload")
      return { status: 404 };
    if (request.headers["content-type"] !== "application/octet-stream") return { status: 400 };
    if (request.body.length !== target.bytes) return { status: 400 };
    build[target.file] = request.body;
    buildUploads.delete(token);
    return { status: 200 };
  };

  const server = createServer(async (incoming: IncomingMessage, outgoing: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(incoming.url ?? "/", "http://x");
    const host = String(incoming.headers["x-fake-host"] ?? incoming.headers.host ?? "");
    let json: Record<string, unknown> | null = null;
    if (incoming.headers["content-type"]?.includes("json") && body.length > 0) {
      json = JSON.parse(body.toString()) as Record<string, unknown>;
    }
    const request: RecordedRequest = {
      method: incoming.method ?? "GET",
      path: url.pathname,
      host,
      endpoint: null,
      query: url.searchParams,
      headers: incoming.headers,
      body,
      json,
    };
    if (host !== FAKE_UPLOAD_HOST)
      request.endpoint = matchEndpoint(request.method, request.path)?.name ?? null;
    fake.requests.push(request);
    const answer = fake.intercept(request) ?? route(request);
    if (request.endpoint) checkAnswer(request.endpoint, answer, fake.violations);
    if (answer.raw) {
      outgoing.writeHead(answer.status, { "content-type": "application/octet-stream" });
      outgoing.end(answer.raw);
      return;
    }
    const empty = answer.body === undefined;
    outgoing.writeHead(answer.status, {
      ...(empty ? {} : { "content-type": "application/json" }),
      ...answer.headers,
    });
    outgoing.end(empty ? undefined : JSON.stringify(answer.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  fake.url = `http://127.0.0.1:${port}`;
  fake.fetch = (async (input, init = {}) => {
    const target = new URL(String(input instanceof Request ? input.url : input));
    if (target.host !== FAKE_UPLOAD_HOST) return fetch(input, init);
    const local = new URL(`${target.pathname}${target.search}`, fake.url);
    const headers = new Headers(init.headers);
    headers.set("x-fake-host", FAKE_UPLOAD_HOST);
    return fetch(local, { ...init, headers });
  }) as typeof fetch;
  fake.close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return fake;
}

/** An error answer of the contract. */
export function fail(code: CloudRemoteErrorCode, more: Record<string, unknown> = {}): Answer {
  return {
    status: CLOUD_REMOTE_ERROR_STATUS[code],
    body: { error: { code, message: `The fake refused the request: ${code}.`, ...more } },
  };
}

type Input = {
  ids: Record<string, string>;
  vm: FakeVm | undefined;
  body: Record<string, unknown>;
  query: URLSearchParams;
};

type EndpointShape = {
  method: string;
  path: string;
  idempotent: boolean;
  status: number;
  body?: z.ZodType;
  query?: z.ZodType;
  response: z.ZodType | null;
};

function matchEndpoint(
  method: string,
  path: string,
): { name: CloudRemoteEndpointName; ids: Record<string, string> } | null {
  if (!path.startsWith(`${CLOUD_REMOTE_BASE_PATH}/`)) return null;
  const parts = path.slice(CLOUD_REMOTE_BASE_PATH.length).split("/");
  for (const [name, endpoint] of Object.entries(CLOUD_REMOTE_ENDPOINTS)) {
    if (endpoint.method !== method) continue;
    const template = endpoint.path.split("/");
    if (template.length !== parts.length) continue;
    const ids: Record<string, string> = {};
    const same = template.every((part, index) => {
      const value = parts[index] ?? "";
      const slot = /^\{(\w+)\}$/.exec(part);
      if (slot?.[1]) ids[slot[1]] = decodeURIComponent(value);
      return slot ? value.length > 0 : part === value;
    });
    if (same) return { name: name as CloudRemoteEndpointName, ids };
  }
  return null;
}

function requestProblems(endpoint: EndpointShape, request: RecordedRequest, apiKey: string) {
  const contract: string[] = [];
  const auth = request.headers.authorization !== `Bearer ${apiKey}`;
  if (!consoleUserAgentSchema.safeParse(request.headers["user-agent"]).success)
    contract.push(
      `the User-Agent ${request.headers["user-agent"]} is not ratel-console/<version> (oss)`,
    );
  const key = request.headers["idempotency-key"];
  if (endpoint.idempotent && !idempotencyKeySchema.safeParse(key).success)
    contract.push("no valid Idempotency-Key");
  if (!endpoint.idempotent && key !== undefined)
    contract.push("an Idempotency-Key it does not need");
  let body: unknown;
  if (endpoint.body) {
    const parsed = endpoint.body.safeParse(request.json);
    if (parsed.success) body = parsed.data;
    else contract.push(`the body does not match: ${parsed.error.issues[0]?.path.join(".")}`);
  } else if (request.body.length > 0) {
    contract.push("a body it does not take");
  }
  if (endpoint.query) {
    const query: Record<string, unknown> = {};
    for (const name of new Set(request.query.keys())) {
      const values = request.query.getAll(name);
      query[name] = name === "label" ? values : values[0];
    }
    const parsed = endpoint.query.safeParse(query);
    if (!parsed.success)
      contract.push(`the query does not match: ${parsed.error.issues[0]?.path.join(".")}`);
  }
  return { auth, contract, body };
}

function checkAnswer(name: CloudRemoteEndpointName, answer: Answer, violations: string[]) {
  const endpoint: EndpointShape = CLOUD_REMOTE_ENDPOINTS[name];
  if (answer.status >= 400) {
    if (!cloudRemoteErrorSchema.safeParse(answer.body).success)
      violations.push(`${name}: the error answer does not match`);
    return;
  }
  if (answer.status !== endpoint.status)
    violations.push(`${name}: status ${answer.status}, not ${endpoint.status}`);
  const valid = endpoint.response
    ? endpoint.response.safeParse(answer.body).success
    : answer.body === undefined;
  if (!valid) violations.push(`${name}: the answer does not match`);
}

function vmView(vm: FakeVm) {
  const { id, deploymentId, purpose, state, labels, createdAt, expiresAt } = vm;
  return { id, deploymentId, purpose, state, labels, createdAt, expiresAt };
}

function snapshotView(snapshot: FakeSnapshot) {
  const { id, deploymentId, name, state, createdAt } = snapshot;
  return { id, deploymentId, name, state, createdAt };
}
