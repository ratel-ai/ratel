import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe } from "node:test";
import { createInMemoryUsageLimits } from "@/lib/contracts/usage-limits.fake";
import { sealSecret } from "@/lib/platform/sealed-secrets";
import { createDrizzleBuildStore } from "../adapters/drizzle-build-store";
import { createDrizzleRunStore } from "../adapters/drizzle-run-store";
import { createDrizzleSecretStore } from "../adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "../adapters/drizzle-version-store";
import { createDrizzleVmStore } from "../adapters/drizzle-vm-store";
import { createLocalBundleStore } from "../adapters/local-bundle-store";
import { createLocalDockerProvider } from "../adapters/local-docker-provider";
import type { RatelYaml } from "../domain/config";
import { MAX_PLACES } from "../domain/places";
import { bundleKey } from "../domain/version";
import { type ImageBuildDeps, runImageBuild } from "../image-build-job";
import type { SandboxProvider } from "../ports/sandbox-provider";
import { type RunDeps, startRun } from "../runs";
import {
  bundleInfo,
  COMMIT,
  createSandboxDb,
  DOCKER_SKIP,
  dockerAnswers,
  IMAGE,
  ORGANIZATION_ID,
  PROJECT_ID,
  tarGz,
} from "./support";

/**
 * The image build job and runs on the local Docker provider, with a real image: a busybox HTTP
 * agent that answers `/ratel/health` and echoes the run request as its output. Values with shell
 * characters go through a param, a secret and the name of an image: none runs.
 *
 * Each file that calls {@link describeLocalDocker} has its own deployment and images, so two files
 * can run at the same time, on one Docker daemon or on two CI runners.
 */
const ID = randomUUID().slice(0, 8);
export const DEPLOYMENT = `e2e-${ID}`;
const AGENT_IMAGE = `ratel-e2e-agent:${ID}`;
const KEY = Buffer.alloc(32, 5);
/** Each marker that an injected command would make. */
export const MARKERS = ["/tmp/pwned", "/tmp/pwned-tag", "/tmp/pwned-param", "/tmp/pwned-secret"];
export const EVIL_PARAM = `$(touch /tmp/pwned-param); \`touch /tmp/pwned\` 'a' "b" | ;`;
const EVIL_SECRET = `$(touch /tmp/pwned-secret)';touch /tmp/pwned;'"`;

/** Reads one HTTP request on stdin (nc -e) and answers it. */
const HANDLE_SH = `read -r method path proto
len=0
while IFS= read -r line; do
  line=$(printf '%s' "$line" | tr -d '\\r')
  [ -z "$line" ] && break
  case "$line" in [Cc]ontent-[Ll]ength:*) len=$(printf '%s' "\${line#*:}" | tr -d ' ') ;; esac
done
body=""
[ "$len" -gt 0 ] && body=$(head -c "$len")
case "$path" in
  /ratel/health) out='{"ok":true}' ;;
  /ratel/run) out=$(printf '%s' "$body" | sh /agent/answer.sh) ;;
  *) out='{}' ;;
esac
size=$(printf '%s' "$out" | wc -c | tr -d ' ')
printf 'HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nContent-Length: %s\\r\\nConnection: close\\r\\n\\r\\n%s' "$size" "$out"
`;
const ANSWER_SH = `req=$(cat)
printf '{"output":{"agent":"e2e","secretSet":%s,"echo":%s}}' "$([ -n "$OPENAI_API_KEY" ] && echo true || echo false)" "$req"
`;
const AGENT_DOCKERFILE = `FROM busybox:1.37
COPY handle.sh answer.sh /agent/
CMD ["sh", "-c", "exec nc -lk -p \\"\${PORT:-8080}\\" -e sh /agent/handle.sh"]
`;

/** What the tests of one file share: the real provider, a pushed image, and what both did. */
export type LocalDocker = {
  /** A folder for the files of the tests. */
  work: string;
  /** The `docker save` tarball of the agent. */
  bundle: Buffer;
  provider: SandboxProvider;
  /** The VMs that were deleted, each with the markers found in it just before. */
  checked: Array<{ vmRef: string; markers: string }>;
  /** Each VM start: its purpose and its snapshot. */
  starts: Array<{ purpose: string; fromSnapshot?: string; keepSnapshots: boolean }>;
  /** The snapshots to delete at the end. */
  snapshots: string[];
};

const docker = dockerAnswers();

/** The tests of `define` on the local Docker daemon. They skip when it does not answer. */
export function describeLocalDocker(define: (e2e: LocalDocker) => void): void {
  describe("local Docker provider, end to end", {
    skip: docker ? false : `${DOCKER_SKIP}: local-docker end-to-end skipped`,
    timeout: 900_000,
  }, () => {
    const checked: LocalDocker["checked"] = [];
    const starts: LocalDocker["starts"] = [];
    // `before` sets the fields that need Docker.
    const e2e = { checked, starts, snapshots: [] as string[] } as unknown as LocalDocker;

    before(() => {
      e2e.work = mkdtempSync(join(tmpdir(), "ratel-e2e-"));
      const context = tarGz([
        { name: "Dockerfile", body: AGENT_DOCKERFILE },
        { name: "handle.sh", body: HANDLE_SH },
        { name: "answer.sh", body: ANSWER_SH },
      ]);
      dockerOk(["build", "--quiet", "--tag", AGENT_IMAGE, "-"], context);
      e2e.bundle = dockerOk(["save", AGENT_IMAGE]);
      const local = createLocalDockerProvider({ deploymentId: DEPLOYMENT });
      // Each VM is searched for the markers before it goes.
      e2e.provider = {
        ...local,
        startVm(request) {
          const { purpose, fromSnapshot, keepSnapshots } = request;
          starts.push({ purpose, fromSnapshot, keepSnapshots });
          return local.startVm(request);
        },
        async deleteVm(vmRef) {
          const found = await local
            .exec(vmRef, { command: `ls -1d ${MARKERS.join(" ")} 2>/dev/null; true`, timeoutS: 30 })
            .catch(() => ({ stdout: "" }));
          checked.push({ vmRef, markers: found.stdout.trim() });
          return local.deleteVm(vmRef);
        },
      };
    });

    after(async () => {
      const left = await e2e.provider.listVms({}).catch(() => []);
      for (const vm of left) await e2e.provider.deleteVm(vm.vmRef).catch(() => undefined);
      for (const name of e2e.snapshots)
        await e2e.provider.deleteSnapshot(name).catch(() => undefined);
      spawnSync("docker", ["image", "rm", "-f", AGENT_IMAGE]);
      rmSync(e2e.work, { recursive: true, force: true });
    });

    define(e2e);
  });
}

/** A project with its stores, and the build job and the runs over the provider. */
export async function setup({ provider, work }: LocalDocker) {
  const { db } = await createSandboxDb();
  const versions = createDrizzleVersionStore(db);
  const builds = createDrizzleBuildStore(db);
  const secrets = createDrizzleSecretStore(db);
  const runs = createDrizzleRunStore(db);
  const vms = createDrizzleVmStore(db);
  const dir = join(work, randomUUID());
  mkdirSync(dir);
  const bundles = createLocalBundleStore(dir);
  const sealed = sealSecret(KEY, { projectId: PROJECT_ID, name: "OPENAI_API_KEY" }, EVIL_SECRET);
  await secrets.set(PROJECT_ID, "OPENAI_API_KEY", sealed, "user_1");
  const pending: Array<Promise<void>> = [];
  const buildDeps: ImageBuildDeps = {
    builds,
    bundles,
    provider,
    deploymentId: DEPLOYMENT,
    secrets,
    vms,
    limits: createInMemoryUsageLimits(),
    organizationIdOf: async () => ORGANIZATION_ID,
    callbackUrl: () => "http://127.0.0.1:9",
    sealingKey: () => ({ ok: true, key: KEY }),
    enabled: async () => true,
    now: () => new Date(),
    every: () => () => {},
  };
  const runDeps: RunDeps = {
    runsPerVm: MAX_PLACES,
    runs,
    vms,
    versions,
    secrets,
    provider,
    limits: createInMemoryUsageLimits(),
    sealingKey: () => ({ ok: true, key: KEY }),
    callbackUrl: () => "http://127.0.0.1:9",
    now: () => new Date(),
    background: (task) => {
      pending.push(task());
    },
  };
  return {
    versions,
    /** A pushed version of this tarball. */
    async version(config: RatelYaml, tarball: Buffer): Promise<string> {
      const created = await versions.create(
        {
          projectId: PROJECT_ID,
          apiKeyId: null,
          config,
          image: IMAGE,
          git: { commit: COMMIT, dirty: false },
          bundle: bundleInfo(tarball),
        },
        async () => ({ ok: true }),
      );
      assert.ok(created.ok);
      await bundles.put(bundleKey(created.version), chunks(tarball), bundleInfo(tarball));
      await versions.markUploaded(PROJECT_ID, created.version.id);
      return created.version.id;
    },
    build: (versionId: string) => runImageBuild(PROJECT_ID, { versionId }, buildDeps),
    /** Builds a version that must get ready. A failure shows the reason and the log. */
    async ready(versionId: string): Promise<void> {
      await runImageBuild(PROJECT_ID, { versionId }, buildDeps);
      const read = await versions.get(PROJECT_ID, versionId);
      assert.equal(
        read?.status,
        "ready",
        `${read?.reason}\n${read?.buildLog}\n${JSON.stringify(read?.smoke)}`,
      );
    },
    /** Starts a run and waits for its end. */
    async run(versionId: string, options: { params?: Record<string, unknown> }) {
      const started = await startRun(
        versionId,
        { message: "hi" },
        {
          projectId: PROJECT_ID,
          organizationId: ORGANIZATION_ID,
          requestedBy: "user_1",
          ...options,
        },
        runDeps,
      );
      assert.ok(started.ok, JSON.stringify(started));
      for (let task = pending.shift(); task; task = pending.shift()) await task;
      const run = await runs.get(PROJECT_ID, started.run.id);
      assert.ok(run);
      return run;
    },
  };
}

function dockerOk(args: string[], input?: Buffer): Buffer {
  return run("docker", args, input);
}

export function listed(args: string[]): string {
  return dockerOk(args).toString().trim().split("\n").slice(1).join("\n");
}

export function run(file: string, args: string[], input?: Buffer): Buffer {
  const done = spawnSync(file, args, { input, maxBuffer: 512 * 1024 * 1024, timeout: 300_000 });
  assert.equal(done.status, 0, `${file} ${args[0]}: ${done.stderr?.toString()}`);
  return done.stdout;
}

async function* chunks(body: Buffer) {
  for (let at = 0; at < body.length; at += 64 * 1024) yield body.subarray(at, at + 64 * 1024);
}
