import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { type ContainerRunInput, runContainer } from "../container-run";
import type { RatelYaml } from "../domain/config";
import { MAX_RESPONSE_BYTES } from "../domain/contract";
import { startVmSession } from "../vm-session";
import { scriptAgent } from "./fake-agent";
import { createFakeProvider } from "./fake-provider";
import { CONFIG } from "./support";

const COMMAND_CONFIG = {
  ...CONFIG,
  run: { mode: "command", command: ["node", "agent.js", "it's"], timeoutSeconds: 60 },
} satisfies RatelYaml;

for (const config of [CONFIG, COMMAND_CONFIG] as RatelYaml[]) {
  test(`each command of a ${config.run?.mode} run is valid shell syntax`, async () => {
    const provider = createFakeProvider();
    scriptAgent(provider);
    const vm = await startVmSession(provider, {
      projectId: "p1",
      purpose: "run",
      ttlS: 60,
      labels: {},
      network: { inbound: "closed", outbound: { mode: "deny" } },
      keepSnapshots: false,
    });
    await runContainer(vm, {
      name: "run-1",
      filePrefix: "/tmp/ratel-run-1-",
      config,
      tag: "ratel-agent:1",
      secrets: {},
      request: {},
      timeoutS: 30,
      onAnswer: async () => {},
    });
    assert.ok(provider.execs.length > 1);
    for (const { command } of provider.execs) {
      // `bash -n` reads the command and runs nothing.
      const checked = spawnSync("bash", ["-n", "-c", command]);
      assert.equal(checked.status, 0, `${command}\n${checked.stderr.toString()}`);
    }
  });
}

// Live (RP-421): a VM from a saved snapshot is ready before Docker has loaded its images, so a
// `docker run` right after the start tried a registry pull and failed.
async function runIn(
  script: Parameters<typeof scriptAgent>[1],
  config: RatelYaml = CONFIG,
  onAnswer?: ContainerRunInput["onAnswer"],
) {
  const provider = createFakeProvider();
  scriptAgent(provider, script);
  const vm = await startVmSession(provider, {
    projectId: "p1",
    purpose: "smoke",
    ttlS: 60,
    labels: {},
    network: { inbound: "closed", outbound: { mode: "deny" } },
    keepSnapshots: false,
  });
  const ran = await runContainer(vm, {
    name: "smoke-1",
    filePrefix: "/tmp/ratel-smoke-",
    config,
    tag: "ratel-agent:1",
    secrets: {},
    request: {},
    timeoutS: 30,
    ...(onAnswer ? { onAnswer } : {}),
  });
  return { ran, commands: provider.execs.map((exec) => exec.command) };
}

for (const config of [CONFIG, COMMAND_CONFIG] as RatelYaml[]) {
  test(`a ${config.run?.mode} run waits for the image before it makes the container`, async () => {
    const { ran, commands } = await runIn({}, config);
    assert.equal(ran.answer.ok, true);
    const wait = commands.findIndex((c) => c.includes("docker image inspect ratel-agent:1"));
    const make = commands.findIndex((c) => /^docker (run -d|create)/.test(c));
    assert.ok(wait >= 0 && make > wait, commands.join("\n"));
  });

  test(`a ${config.run?.mode} run whose image never comes fails as no_health, with no container`, async () => {
    const { ran, commands } = await runIn({ imageMissingPolls: "never" }, config);
    assert.equal(ran.answer.ok, false);
    // The codes are the codes of the CLI: no new code for this case.
    assert.equal(!ran.answer.ok && ran.answer.error.code, "no_health");
    assert.match(!ran.answer.ok ? ran.answer.error.message : "", /image .* is not in the VM/);
    assert.ok(!commands.some((c) => /^docker (run -d|create)/.test(c)), commands.join("\n"));
  });
}

test("a container that does not start names the error of Docker, not its help line", async () => {
  const startError =
    "Unable to find image 'ratel-agent:1' locally\ndocker: Error response from daemon: failed to resolve reference\n\nRun 'docker run --help' for more information\n";
  const { ran } = await runIn({ starts: false, startError });
  assert.equal(ran.answer.ok, false);
  const message = ran.answer.ok ? "" : ran.answer.error.message;
  assert.match(message, /Error response from daemon: failed to resolve reference/);
  assert.doesNotMatch(message, /--help/);
});

test("an HTTP answer over the cap is too_large, and the VM sends at most the cap", async () => {
  const body = JSON.stringify({ output: "x".repeat(MAX_RESPONSE_BYTES) });
  const { ran, commands } = await runIn({ answer: { status: 200, body } });
  assert.equal(!ran.answer.ok && ran.answer.error.code, "too_large");
  const call = commands.find((command) => command.includes("/ratel/run")) ?? "";
  assert.match(call, new RegExp(`head -c ${MAX_RESPONSE_BYTES + 1}`));
});

test("a command answer over the cap is too_large, and the VM sends at most the cap", async () => {
  const stdout = "y".repeat(MAX_RESPONSE_BYTES + 1);
  const { ran, commands } = await runIn({ command: { exitCode: 0, stdout } }, COMMAND_CONFIG);
  assert.equal(!ran.answer.ok && ran.answer.error.code, "too_large");
  const call = commands.find((command) => command.startsWith("docker create")) ?? "";
  assert.match(call, new RegExp(`head -c ${MAX_RESPONSE_BYTES + 1}`));
  // The stderr of the command (the logs) is cut on the VM too.
  assert.match(call, /tail -c \d+/);
});

// Live: `docker rm -f` killed the agent while its OTLP exporter still sent the spans of the run, so
// the trace of the run never reached Ratel. The teardown stops the container first: SIGTERM, a
// short grace period, then SIGKILL.
for (const config of [CONFIG, COMMAND_CONFIG] as RatelYaml[]) {
  test(`a ${config.run?.mode} run stops its container with a short grace period before it removes it`, async () => {
    const { commands } = await runIn({}, config);
    const teardown = commands.at(-1) ?? "";
    const stop = /docker stop -t (\d+) smoke-1\b/.exec(teardown);
    assert.ok(stop, teardown);
    const graceS = Number(stop[1]);
    assert.ok(graceS >= 1 && graceS <= 10, `grace period ${graceS} s`);
    const removal = teardown.indexOf("docker rm -f -v smoke-1");
    assert.ok(removal > teardown.indexOf("docker stop"), teardown);
  });
}

/** The outcome of a run, its reports to `onAnswer`, and its commands. */
async function answered(script: Parameters<typeof scriptAgent>[1], config: RatelYaml = CONFIG) {
  const reports: string[] = [];
  const { ran, commands } = await runIn(
    { memory: "available_kb 1", ...script },
    config,
    async (report) => {
      reports.push(report);
    },
  );
  return { ran, reports, commands };
}

test("the caller hears of an answer, with the memory of the VM, also when the answer is an error", async () => {
  assert.deepEqual((await answered({})).reports, ["available_kb 1"]);
  const failed = await answered({ answer: { status: 500, body: "{}" } });
  assert.equal(failed.ran.answer.ok, false);
  assert.deepEqual(failed.reports, ["available_kb 1"]);
});

// Such an agent can still work and take more memory, or its container has ended already.
for (const [what, script, config] of [
  ["that did not answer in time", { answer: { curlExit: 28 } }, CONFIG],
  ["that closed with no answer", { answer: { curlExit: 52 } }, CONFIG],
  [
    "whose answer is too large",
    { answer: { status: 200, body: "x".repeat(MAX_RESPONSE_BYTES + 1) } },
    CONFIG,
  ],
  ["that is not healthy", { health: "never" }, CONFIG],
  ["in command mode", {}, COMMAND_CONFIG],
] as Array<[string, Parameters<typeof scriptAgent>[1], RatelYaml]>) {
  test(`the caller hears of no answer of an agent ${what}`, async () => {
    assert.deepEqual((await answered(script, config)).reports, []);
  });
}

test("the memory of the VM is read only for a caller that asks for it", async () => {
  const { commands } = await runIn({});
  assert.ok(!commands.some((command) => command.includes("MemAvailable")), commands.join("\n"));
});

test("a container that answered is the first one that the kernel ends, before its place is free", async () => {
  const { commands } = await answered({});
  const at = (text: string) => commands.findIndex((command) => command.includes(text));
  // The command that puts it first is the one whose report comes before `onAnswer`.
  assert.ok(at("oom_score_adj") >= 0);
  assert.equal(at("oom_score_adj"), at("MemAvailable"));
  assert.ok(at("oom_score_adj") < at("docker stop"));
  assert.equal((await runIn({})).commands.join().includes("oom_score_adj"), false);
});

test("a caller that fails on the answer changes nothing of the run", async () => {
  const { ran } = await runIn({}, CONFIG, async () => {
    throw new Error("the database did not answer");
  });
  assert.equal(ran.answer.ok, true);
  assert.equal(ran.cleaned, true);
});
