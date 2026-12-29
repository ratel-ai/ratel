import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import {
  createLocalDockerProvider,
  type DockerCall,
  type DockerCallOptions,
  type DockerCli,
  dockerCli,
} from "../adapters/local-docker-provider";
import { snapshotName } from "../domain/snapshot-name";
import {
  ProviderRefused,
  ProviderUnavailable,
  type SandboxProvider,
  type StartVmRequest,
} from "../ports/sandbox-provider";

/** User values with shell characters: each must stay one whole argv entry. */
const EVIL = `$(touch /tmp/pwned); \`id\` 'a' "b" | rm -rf / & echo`;
const START: StartVmRequest = {
  projectId: "p1",
  purpose: "run",
  ttlS: 600,
  labels: { "ratel-version": EVIL },
  network: { inbound: "closed", outbound: { mode: "deny" } },
  keepSnapshots: false,
};

const VM = "ratel-vm-0123456789ab";
/** The limit of `evals.docker.integration.test.ts`: a step that does not return ends before it. */
const TEST_LIMIT_MS = 420_000;

type Call = { args: readonly string[]; stdin: string | null };

/** A Docker CLI that answers every call with success and records its argv and stdin. */
function spyDocker(answer: (args: readonly string[]) => Partial<DockerCall> = () => ({})) {
  const calls: Call[] = [];
  const docker: DockerCli = async (args, options = {}) => {
    calls.push({ args, stdin: options.stdin === undefined ? null : await textOf(options.stdin) });
    return { exitCode: 0, stdout: "", stderr: "", timedOut: false, ...answer(args) };
  };
  return { calls, docker };
}

test("exec gives the command to bash as one argv entry, with the timeout and stdin", async () => {
  const { calls, docker } = spyDocker();
  const provider = createLocalDockerProvider({ deploymentId: "dev", docker });
  const command = `echo ${EVIL}`;
  await provider.exec("ratel-vm-0123456789ab", { command, timeoutS: 30, stdin: EVIL });
  const call = calls.at(-1);
  assert.deepEqual(call?.args, [
    "exec",
    "-i",
    "ratel-vm-0123456789ab",
    "timeout",
    "-k",
    "5",
    "30",
    "bash",
    "-c",
    command,
  ]);
  assert.equal(call?.stdin, EVIL);
});

test("exec reports the exit code, and the timeout of a command that ran out of time", async () => {
  const { docker } = spyDocker(() => ({ exitCode: 124, stdout: "part", timedOut: true }));
  const provider = createLocalDockerProvider({ deploymentId: "dev", docker });
  const ran = await provider.exec("ratel-vm-0123456789ab", { command: "sleep 9", timeoutS: 1 });
  assert.deepEqual(ran, { exitCode: null, stdout: "part", stderr: "", timedOut: true });
  const quick = createLocalDockerProvider({
    deploymentId: "dev",
    docker: spyDocker(() => ({ exitCode: 3 })).docker,
  });
  const three = await quick.exec("ratel-vm-0123456789ab", { command: "exit 3", timeoutS: 30 });
  assert.deepEqual(three, { exitCode: 3, stdout: "", stderr: "", timedOut: false });
});

test("writeFile streams the body on stdin and passes the path as its own argv entry", async () => {
  const { calls, docker } = spyDocker();
  const provider = createLocalDockerProvider({ deploymentId: "dev", docker });
  const body = Buffer.from(`A=${EVIL}\n`);
  await provider.writeFile("ratel-vm-0123456789ab", {
    path: "/tmp/ratel-env",
    body,
    size: body.length,
  });
  const call = calls.at(-1);
  assert.deepEqual(call?.args.slice(-2), ["/tmp/ratel-env", String(body.length)]);
  assert.deepEqual(call?.args.slice(0, 5), ["exec", "-i", "ratel-vm-0123456789ab", "sh", "-c"]);
  assert.match(call?.args[5] ?? "", /umask 077/);
  assert.equal(call?.stdin, body.toString());
  assert.ok(calls.every(({ args }) => !args.some((arg) => arg !== EVIL && arg.includes("pwned"))));
});

test("writeFile ends when Docker loses the end of stdin", async () => {
  // Docker loses it sometimes, most of all for an empty file: the command then waits forever.
  const dir = mkdtempSync("/tmp/ratel-lost-eof-");
  const provider = createLocalDockerProvider({ deploymentId: "dev", docker: dockerWithoutEof });
  try {
    for (const body of ["", "A=1\n", "x".repeat(200_000)]) {
      const path = `${dir}/file-${body.length}`;
      await provider.writeFile(VM, { path, body: Buffer.from(body), size: body.length });
      assert.equal(readFileSync(path, "utf8"), body);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("exec with an empty stdin gives the command no open stdin", async () => {
  const { calls, docker } = spyDocker();
  const provider = createLocalDockerProvider({ deploymentId: "dev", docker });
  await provider.exec(VM, { command: "cat", timeoutS: 30, stdin: "" });
  assert.ok(!calls[0]?.args.includes("-i"));
  assert.equal(calls[0]?.stdin, null);
});

test("each Docker call has a limit, and one that does not return is an error with its step", async () => {
  const snapshot = snapshotName("dev", "0b6c1f0e-5d0a-4c55-9f4e-3d2b1a0f9e8d");
  const small = { path: "/tmp/a", body: Buffer.from("x"), size: 1 };
  const steps: Array<[string, (provider: SandboxProvider) => Promise<unknown>, RegExp]> = [
    ["image inspect --format {{.Id}}", (p) => p.startVm(START), /VM image was not read/],
    ["build", (p) => p.startVm(START), /VM image was not built/],
    ["create", (p) => p.startVm(START), /VM was not created/],
    ["start", (p) => p.startVm(START), /VM did not start/],
    ["exec", (p) => p.startVm(START), /Docker did not start in the sandbox/],
    [
      "image inspect --format {{index",
      (p) => p.startVm({ ...START, fromSnapshot: snapshot }),
      /snapshot was not read/,
    ],
    ["run", (p) => p.startVm({ ...START, fromSnapshot: snapshot }), /snapshot was not copied/],
    ["exec", (p) => p.writeFile(VM, small), /file was not written/],
    ["stop", (p) => p.saveSnapshot(VM, "snap"), /VM did not stop/],
    ["commit", (p) => p.saveSnapshot(VM, "snap"), /snapshot was not saved/],
    ["volume create", (p) => p.saveSnapshot(VM, "snap"), /snapshot was not saved/],
    ["run", (p) => p.saveSnapshot(VM, "snap"), /snapshot was not saved/],
    ["rm", (p) => p.deleteVm(VM), /VM was not deleted/],
    ["image rm", (p) => p.deleteSnapshot("snap"), /snapshot was not deleted/],
    ["volume rm", (p) => p.deleteSnapshot("snap"), /snapshot was not deleted/],
    ["container inspect", (p) => p.vmStatus(VM), /VM state was not read/],
    ["ps", (p) => p.listVms({}), /VMs were not listed/],
    ["container inspect", (p) => p.listVms({}), /VMs were not listed/],
    ["volume ls", (p) => p.listSnapshots(), /snapshots were not listed/],
  ];
  for (const [step, act, message] of steps) {
    const provider = createLocalDockerProvider({
      deploymentId: "dev",
      docker: dockerStuckAt(step, snapshot),
      readyTimeoutMs: 0,
    });
    await assert.rejects(act(provider), (error: unknown) => {
      assert.ok(error instanceof ProviderUnavailable, `${step}: ${error}`);
      assert.match(error.message, message, step);
      assert.match(error.message, /did not (answer|start)/, step);
      return true;
    });
  }
});

test("the limit of a Docker call holds when a child of the CLI keeps its output open", {
  timeout: 20_000,
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "ratel-fake-docker-"));
  const before = process.env.PATH;
  // As a CLI plugin: the kill of the CLI does not end it.
  writeFileSync(join(dir, "docker"), "#!/bin/sh\nsleep 60 &\necho $!\nwait\n");
  chmodSync(join(dir, "docker"), 0o755);
  process.env.PATH = `${dir}${delimiter}${before}`;
  try {
    const ran = await dockerCli(["build"], { timeoutMs: 1000 });
    assert.equal(ran.timedOut, true);
    assert.equal(ran.exitCode, null);
    const childPid = Number(ran.stdout.trim());
    if (childPid > 0) process.kill(childPid);
  } finally {
    process.env.PATH = before;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeFile refuses a path outside /tmp and /home/user, or with shell characters", async () => {
  const { calls, docker } = spyDocker();
  const provider = createLocalDockerProvider({ deploymentId: "dev", docker });
  const body = Buffer.from("x");
  for (const path of ["/etc/passwd", "/tmp/../etc/x", "/tmp/$(touch /tmp/pwned)", "/home/user"]) {
    await assert.rejects(
      provider.writeFile("ratel-vm-0123456789ab", { path, body, size: 1 }),
      ProviderRefused,
    );
  }
  assert.equal(calls.length, 0);
});

test("startVm passes each label as one argv entry and marks the VM of the deployment", async () => {
  const { calls, docker } = spyDocker((args) =>
    args[0] === "exec" ? { exitCode: 0 } : { stdout: "" },
  );
  const provider = createLocalDockerProvider({ deploymentId: "dev", docker });
  const { vmRef } = await provider.startVm(START);
  assert.match(vmRef, /^ratel-vm-[a-f0-9]{12}$/);
  const create = calls.find(({ args }) => args[0] === "create");
  assert.ok(create);
  const labels = create.args.flatMap((arg, i) => (create.args[i - 1] === "--label" ? [arg] : []));
  assert.ok(labels.includes(`ratel-version=${EVIL}`));
  assert.ok(labels.includes("ratel-deployment=dev"));
  assert.ok(labels.includes("ratel-local-vm=1"));
  assert.ok(labels.includes("ratel-purpose=run"));
  assert.ok(create.args.includes("--privileged"));
});

test("a VM does not start from a snapshot that is not there", async () => {
  const { docker } = spyDocker((args) =>
    args[0] === "image" && args.some((arg) => arg.startsWith("ratel-local-snap:"))
      ? { exitCode: 1, stderr: "Error: No such image" }
      : {},
  );
  const provider = createLocalDockerProvider({ deploymentId: "dev", docker });
  await assert.rejects(
    provider.startVm({ ...START, fromSnapshot: "rv-none" }),
    (error: unknown) => error instanceof ProviderRefused && error.status === 404,
  );
});

test("a snapshot name or a VM reference that is not plain never reaches Docker", async () => {
  const { calls, docker } = spyDocker();
  const provider = createLocalDockerProvider({ deploymentId: "dev", docker });
  await assert.rejects(provider.saveSnapshot("ratel-vm-0123456789ab", EVIL));
  await assert.rejects(provider.startVm({ ...START, fromSnapshot: EVIL }), ProviderRefused);
  await provider.deleteSnapshot(EVIL);
  await provider.deleteVm(EVIL);
  assert.deepEqual(await provider.vmStatus(EVIL), { state: "gone" });
  await assert.rejects(provider.exec(EVIL, { command: "true", timeoutS: 1 }), ProviderRefused);
  assert.ok(calls.every(({ args }) => !args.includes(EVIL)));
});

test("listVms asks only for the VMs of this deployment, each label one filter", async () => {
  const { calls, docker } = spyDocker();
  const provider = createLocalDockerProvider({ deploymentId: "dev", docker });
  assert.deepEqual(await provider.listVms({ "ratel-purpose": "run", odd: EVIL }), []);
  const ps = calls.find(({ args }) => args[0] === "ps");
  assert.ok(ps);
  const filters = ps.args.flatMap((arg, i) => (ps.args[i - 1] === "--filter" ? [arg] : []));
  assert.deepEqual(
    filters.sort(),
    [
      "label=ratel-deployment=dev",
      "label=ratel-local-vm=1",
      "label=ratel-purpose=run",
      `label=odd=${EVIL}`,
    ].sort(),
  );
});

test("listSnapshots lists only the snapshots of this deployment with the name of a version", async () => {
  const version = "0b6c1f0e-5d0a-4c55-9f4e-3d2b1a0f9e8d";
  const ours = snapshotName("dev", version);
  const names = [ours, snapshotName("dev-2", version), `rv-${version}`, "rc-contract", ""];
  const { calls, docker } = spyDocker((args) =>
    args[0] === "volume" ? { stdout: `${names.join("\n")}\n` } : {},
  );
  const provider = createLocalDockerProvider({ deploymentId: "dev", docker });
  assert.deepEqual(await provider.listSnapshots(), [{ snapshotRef: ours, versionId: version }]);
  const ls = calls.find(({ args }) => args[0] === "volume");
  assert.ok(ls);
  const filters = ls.args.flatMap((arg, i) => (ls.args[i - 1] === "--filter" ? [arg] : []));
  assert.deepEqual(filters.sort(), ["label=ratel-deployment=dev", "label=ratel-local-snapshot"]);
});

/** `docker exec` on this machine. The command gets all of stdin, but never its end. */
const dockerWithoutEof: DockerCli = (args, options = {}) =>
  new Promise((resolve, reject) => {
    const [command = "", ...rest] = args.slice(args.indexOf(VM) + 1);
    const child = spawn(command, rest, { stdio: ["pipe", "ignore", "ignore"] });
    let timedOut = false;
    const stuck = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 5000);
    child.on("error", reject);
    child.on("close", (exitCode) => {
      clearTimeout(stuck);
      child.stdin.destroy();
      resolve({ exitCode, stdout: "", stderr: "", timedOut });
    });
    child.stdin.on("error", () => undefined);
    void textOf(options.stdin).then((body) => child.stdin.write(body));
  });

/** A Docker CLI whose calls that start with `step` do not return: each ends at its limit. */
function dockerStuckAt(step: string, snapshot: string): DockerCli {
  return async (args, options: DockerCallOptions = {}) => {
    const line = args.join(" ");
    const { timeoutMs } = options;
    assert.ok(timeoutMs !== undefined && timeoutMs < TEST_LIMIT_MS, `the limit of ${line}`);
    if (line.startsWith(step)) return { exitCode: null, stdout: "", stderr: "", timedOut: true };
    const failed = { exitCode: 1, stdout: "", stderr: "", timedOut: false };
    // The VM image is not there, so the provider builds it.
    if (line.startsWith("image inspect --format {{.Id}}")) return failed;
    const stdout = line.startsWith("image inspect") ? snapshot : args[0] === "ps" ? VM : "";
    return { exitCode: 0, stdout, stderr: "", timedOut: false };
  };
}

async function textOf(body: NonNullable<Parameters<DockerCli>[1]>["stdin"]): Promise<string> {
  if (body === undefined) return "";
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return Buffer.from(body).toString();
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}
