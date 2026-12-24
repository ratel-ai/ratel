import { getLogger } from "@/lib/platform/logger";
import { shellQuote } from "../../sandboxes/container-run";
import { tailOf } from "../../sandboxes/domain/contract";
import { GATEWAY_IMAGE } from "../../sandboxes/domain/server-image";
import { envFile } from "../../sandboxes/secret-values";
import type { VmSession } from "../../sandboxes/vm-session";
import type { EvalProfile } from "../domain/profile";
import { GATEWAY_PROGRAM } from "./gateway-program";
import { type Redaction, redactionOf } from "./redaction";

/**
 * One MCP server under test, in a container of its own in a VM, for one run. Its network is
 * internal: it has no route out, the VM has no address on it, and its one neighbour is the gateway
 * (`gateway-program.ts`), which passes only the permitted hosts. Ratel talks to the server through the gateway and
 * {@link VmSession.exec}: nothing in the VM can call Ratel, and no key of Ratel goes in.
 *
 * The secrets of the profile go in through a secret file that Docker reads when it makes the
 * container, and the file goes at once. The containers, the network and the files go at the end,
 * also after a failure.
 */
export type ServerContainerInput = {
  /** The id of the run: a UUID. It names the containers. */
  runId: string;
  /** The image of the server in the VM. */
  tag: string;
  profile: EvalProfile;
  /** The secrets of the profile, and no other. */
  secrets: Record<string, string>;
  egress: EgressPolicy;
};

export type EgressPolicy = {
  /** The hosts that the server may call. */
  allow: string[];
  /** The production hosts that nobody permitted. */
  refused: string[];
  /** Their addresses, as Ratel resolved them: the VM may not resolve a host that it cannot call. */
  refusedAddresses: string[];
};

export type RunningServer = {
  /** The port of the gateway on the loopback of the VM. */
  port: number;
};

/** The server did not start or its seed failed. The message is for the developer, and redacted. */
export class ServerNotReady extends Error {
  /** False when the containers or the files of the run may still be in the VM. */
  cleaned = false;
  constructor(
    message: string,
    readonly logs: string,
  ) {
    super(message);
    this.name = "ServerNotReady";
  }
}

const FRONT_PORT = 8900;
const START_S = 120;
export const READY_WAIT_S = 60;
const SEED_S = 120;
const SLACK_S = 30;
const LOG_BYTES = 64 * 1024;
const GATEWAY_LOG_BYTES = 8 * 1024;
const STOPPED = 2;
const IMAGE_WAIT_S = 60;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const logger = getLogger("mcp-evals/server-container");

export async function withServer<T>(
  vm: VmSession,
  input: ServerContainerInput,
  work: (server: RunningServer) => Promise<T>,
): Promise<{ result: T; logs: string; cleaned: boolean }> {
  if (!UUID.test(input.runId)) throw new Error("the run id is not a UUID");
  const names = namesOf(input.runId, input.profile.transport === "stdio");
  const redaction = redactionOf(Object.values(input.secrets));
  try {
    const server = await start(vm, input, names, redaction);
    const result = await work(server);
    const logs = await logsOf(vm, names, redaction);
    return { result, logs, cleaned: await clean(vm, names) };
  } catch (error) {
    const cleaned = await clean(vm, names);
    if (error instanceof ServerNotReady) error.cleaned = cleaned;
    throw error;
  }
}

type Names = ReturnType<typeof namesOf>;

function namesOf(runId: string, stdio: boolean) {
  return {
    stdio,
    server: `mcp-server-${runId}`,
    gateway: `mcp-gateway-${runId}`,
    network: `mcp-net-${runId}`,
    // Linux permits 15 characters. The first 12 of the id differ for the runs of one VM.
    bridge: `mcp${runId.replaceAll("-", "").slice(0, 12)}`,
    dir: `/tmp/ratel-mcp-${runId}`,
  };
}

async function start(
  vm: VmSession,
  { tag, profile, secrets, egress }: ServerContainerInput,
  names: Names,
  redaction: Redaction,
): Promise<RunningServer> {
  const { server, gateway, network, bridge, dir } = names;
  const token = profile.tokenSecret === null ? undefined : secrets[profile.tokenSecret];
  const config = {
    policy: egress,
    frontPort: FRONT_PORT,
    server: {
      transport: profile.transport,
      host: "server",
      port: profile.port,
      path: profile.path,
    },
  };
  const program = Buffer.from(GATEWAY_PROGRAM);
  await vm.writeFile({ path: `${dir}/gateway.mjs`, body: program, size: program.length });
  // A file, because one line of an env file cannot hold thousands of refused hosts.
  const settings = Buffer.from(JSON.stringify(config));
  await vm.writeFile({ path: `${dir}/gateway.json`, body: settings, size: settings.length });
  const write = async (name: string, env: Record<string, string>) => {
    const body = Buffer.from(envFile(env));
    await vm.writeSecretFile({ path: `${dir}/${name}`, body, size: body.length });
  };
  await write("gateway.env", token === undefined ? {} : { RATEL_SERVER_TOKEN: token });
  await write("server.env", { ...profile.env, ...secrets, PORT: String(profile.port) });

  const command = (profile.command ?? []).map(shellQuote).join(" ");
  // `$GW` is the address of the gateway: the permitted names point to it. As the DNS server it
  // answers nothing, so no other name resolves and none leaves the VM.
  const hosts = egress.allow.map((host) => `--add-host ${shellQuote(host)}:$GW`).join(" ");
  const limits =
    "--pull never --security-opt no-new-privileges --log-opt max-size=1m --log-opt max-file=1";
  const stdio = profile.transport === "stdio";
  const run = `docker run ${stdio ? "-i" : "-d"} --name ${server} ${limits} --cap-drop NET_RAW --memory 2g --pids-limit 512 --network ${network} --network-alias server --dns $GW ${hosts} --env-file ${dir}/server.env ${tag} ${command}`;
  const started = await vm.exec({
    command: [
      "set -e",
      // A VM from a snapshot answers before Docker has loaded its images (`container-run.ts`).
      `for i in $(seq 1 ${IMAGE_WAIT_S}); do docker image inspect ${tag} ${GATEWAY_IMAGE} >/dev/null 2>&1 && break; sleep 1; done`,
      `chmod 755 ${dir}`,
      `chmod 644 ${dir}/gateway.mjs ${dir}/gateway.json`,
      `mkdir ${dir}/io`,
      `mkfifo ${dir}/io/in ${dir}/io/out`,
      `chmod 755 ${dir}/io`,
      `chmod 666 ${dir}/io/in ${dir}/io/out`,
      `docker network create --internal -o com.docker.network.bridge.name=${bridge} ${network} >/dev/null`,
      // Docker gives the VM an address on the bridge, also on an internal network: the server could
      // reach what listens in the VM. It goes, on each Docker version, or the run stops here.
      `docker run --rm --pull never --network host --cap-drop ALL --cap-add NET_ADMIN ${GATEWAY_IMAGE} sh -c 'ip addr flush dev ${bridge} && [ -z "$(ip -o addr show dev ${bridge})" ]'`,
      `docker create --name ${gateway} ${limits} --cap-drop ALL --read-only --user node --memory 256m --pids-limit 64 --sysctl net.ipv4.ip_unprivileged_port_start=0 -p 127.0.0.1::${FRONT_PORT} --env-file ${dir}/gateway.env -v ${dir}/gateway.mjs:/ratel/gateway.mjs:ro -v ${dir}/gateway.json:/ratel/gateway.json:ro -v ${dir}/io:/ratel/io ${GATEWAY_IMAGE} node /ratel/gateway.mjs serve >/dev/null`,
      `rm -f ${dir}/gateway.env`,
      `docker network connect ${network} ${gateway}`,
      `docker start ${gateway} >/dev/null`,
      `GW=$(docker inspect -f '{{(index .NetworkSettings.Networks "${network}").IPAddress}}' ${gateway})`,
      `[ -n "$GW" ]`,
      stdio
        ? // The shell opens the FIFOs, and the gateway opens their other ends.
          `( setsid nohup sh -c ${shellQuote(`GW=$1; ${run} < ${dir}/io/in > ${dir}/io/out 2>/dev/null`)} sh "$GW" >/dev/null 2>&1 & )`
        : `${run} >/dev/null`,
      `docker port ${gateway} ${FRONT_PORT}/tcp | head -n 1`,
    ].join("\n"),
    timeoutS: START_S + IMAGE_WAIT_S,
  });
  const port = Number(/:(\d+)\s*$/.exec(started.stdout.trim())?.[1]);
  if (started.exitCode !== 0 || !port) {
    const why = redaction.text(started.stderr.trim().split("\n").at(-1) ?? "");
    throw new ServerNotReady(`The container of the server did not start. ${why}`.trim(), "");
  }
  const ready = await vm.exec({
    command: [
      `end=$(( $(date +%s) + ${READY_WAIT_S} ))`,
      `while [ "$(date +%s)" -lt "$end" ]; do`,
      // Docker makes the container of a stdio server a moment after the shell starts it.
      `state=$(docker inspect -f '{{.State.Status}}' ${server} 2>/dev/null || echo none)`,
      `case "$state" in exited|dead) exit ${STOPPED};; esac`,
      `[ "$state" = running ] && curl -fsS -o /dev/null --max-time 5 http://127.0.0.1:${port}/ready 2>/dev/null && rm -f ${dir}/server.env && exit 0`,
      "sleep 0.5",
      "done",
      "exit 1",
    ].join("\n"),
    timeoutS: READY_WAIT_S + SLACK_S,
  });
  if (ready.exitCode !== 0) {
    const message =
      ready.exitCode === STOPPED
        ? "The server stopped before it took a connection. Read its logs."
        : `Nothing listens on the port ${profile.port} of the server after ${READY_WAIT_S} s. Check the port of the eval profile.`;
    throw new ServerNotReady(message, await logsOf(vm, names, redaction));
  }
  if (profile.seedCommand !== null) await seed(vm, profile.seedCommand, names, redaction);
  return { port };
}

/** Runs the seed command of the profile in the container of the server. */
async function seed(vm: VmSession, command: string, names: Names, redaction: Redaction) {
  const ran = await vm.exec({
    command: `timeout ${SEED_S} docker exec ${names.server} sh -c ${shellQuote(command)} 2>&1 | tail -c 2000; exit \${PIPESTATUS[0]}`,
    timeoutS: SEED_S + SLACK_S,
  });
  if (ran.exitCode === 0) return;
  // With a secret in the container, the command could print it in a form that nobody can list.
  const output = redaction.secrets ? "" : ran.stdout.trim();
  throw new ServerNotReady(
    `The seed command of the eval profile failed.${output ? ` It printed: ${output.slice(-500)}` : ""}`,
    await logsOf(vm, names, redaction),
  );
}

/**
 * The end of the logs: the output of the server (the stderr of a stdio server, whose stdout is its
 * messages), then each decision of the gateway. Redacted before the last cut.
 */
async function logsOf(vm: VmSession, names: Names, redaction: Redaction): Promise<string> {
  const read = async (output: string, bytes: number) => {
    const { stdout } = await vm.exec({
      command: `docker logs ${output} | tail -c ${bytes}`,
      timeoutS: SLACK_S,
    });
    const whole = Buffer.byteLength(stdout) < bytes;
    return (whole ? redaction.text(stdout) : redaction.cut(stdout)).trim();
  };
  const server = await read(`${names.server} 2>&1${names.stdio ? " >/dev/null" : ""}`, LOG_BYTES);
  const gateway = await read(`${names.gateway} 2>&1`, GATEWAY_LOG_BYTES);
  return tailOf(`${server}\n${gateway}`.trim());
}

async function clean(vm: VmSession, { server, gateway, network, dir }: Names): Promise<boolean> {
  try {
    const removed = await vm.exec({
      command: `docker stop -t 2 ${server} >/dev/null 2>&1; docker rm -f -v ${server} ${gateway} >/dev/null 2>&1; docker network rm ${network} >/dev/null 2>&1; rm -rf ${dir}; [ -z "$(docker ps -aq --filter name=${server} --filter name=${gateway})" ]`,
      timeoutS: START_S,
    });
    return removed.exitCode === 0;
  } catch (error) {
    logger.warn({ err: error }, "server container not removed");
    return false;
  }
}
