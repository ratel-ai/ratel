import { getLogger } from "@/lib/platform/logger";
import type { RatelYaml } from "./domain/config";
import {
  type ContainerAnswer,
  judgeCommandAnswer,
  judgeHttpAnswer,
  MAX_RESPONSE_BYTES,
  redact,
  tailOf,
  tooLarge,
} from "./domain/contract";
import type { RunUsage } from "./domain/places";
import { envFile } from "./secret-values";
import type { VmSession } from "./vm-session";

/**
 * One run of an agent image in a new container of a VM: the smoke check of a version and each
 * run use it. The variables go in a file under /tmp, never on a command line: the service keeps
 * command lines. Docker reads the file when it creates the container, and the file goes at once.
 * Each container has its own name, its own files and its own host port, so runs on one VM do not
 * clash. The container, its anonymous volumes and the files are removed at the end, also after a
 * failure. The env file is a secret file of the {@link VmSession}: after it, the VM never becomes a
 * snapshot.
 */
export type ContainerRunInput = {
  /** The name of the container. It is unique in the VM. */
  name: string;
  /** The start of the paths of the files of this run, e.g. `/tmp/ratel-smoke-`. */
  filePrefix: string;
  config: RatelYaml;
  /** The image in the VM. */
  tag: string;
  /** The secret values. Their names go in `RATEL_SECRET_NAMES`. */
  secrets: Record<string, string>;
  /** Other variables. */
  env?: Record<string, string>;
  /** More values that the output and the logs must not show. */
  hidden?: readonly string[];
  /** The `run-request`. */
  request: unknown;
  timeoutS: number;
};

export type ContainerRun = {
  /** Redacted. */
  answer: ContainerAnswer;
  durationMs: number;
  /** Redacted, and the end only. */
  logs: string;
  /** False when the removal of the container or its files did not run. */
  cleaned: boolean;
  /** What the container used. Null: it ended before the reading (each command mode run does). */
  usage?: RunUsage | null;
  /** Ratel did not do the work (a rule, a budget): the answer says nothing about what it tests. */
  notRun?: boolean;
};

export const DEFAULT_PORT = 8080;
export const DEFAULT_TIMEOUT_S = 300;
/** The total wait for `GET /ratel/health`. */
export const HEALTH_WAIT_S = 60;
/**
 * The wait for the image in the VM. A VM from a saved snapshot is ready before Docker has loaded
 * its images (about 2 s later, and no Docker command waits for them): a `docker run` before that
 * tries a registry pull and fails.
 */
export const IMAGE_WAIT_S = 60;
/** The time that a command needs beyond its own timeout. */
const SLACK_S = 30;
const DOCKER_STEP_S = 120;
/**
 * The grace period of `docker stop` at the end of a run: the agent gets SIGTERM, then SIGKILL after
 * this many seconds. Its OTLP exporter may still send the spans of the run after the answer, and a
 * kill cuts that export, so the trace of the run never reaches Ratel. A container that exits on
 * SIGTERM, or has exited already, ends the wait at once.
 */
export const STOP_GRACE_S = 5;
/** The shell keeps at most this end of the logs, before the redaction cuts it again. */
const SHELL_LOG_BYTES = 256 * 1024;
/** The VM sends at most this much of an answer: one byte more than the cap shows that it is over. */
const ANSWER_BYTES = MAX_RESPONSE_BYTES + 1;
/** Exit codes of the health wait. */
const STOPPED = 2;
const NOTHING_LISTENS = 3;
/** curl: the time is over; the connection failed. */
const CURL_TIMEOUT = 28;
/** `timeout` ends with 124 when the time is over. */
const COMMAND_TIMEOUT = 124;

const logger = getLogger("sandboxes/container-run");

/** The mark of an error that came before the first command that makes the container. */
const BEFORE_CONTAINER = Symbol("ratel.sandbox.before_container");

/** True when {@link runContainer} threw this error before the agent could start. */
export function failedBeforeContainer(error: unknown): boolean {
  return typeof error === "object" && error !== null && BEFORE_CONTAINER in error;
}

export async function runContainer(vm: VmSession, input: ContainerRunInput): Promise<ContainerRun> {
  const { config, secrets, filePrefix } = input;
  const port = config.run?.port ?? DEFAULT_PORT;
  const files = {
    env: `${filePrefix}env`,
    request: `${filePrefix}request.json`,
    exit: `${filePrefix}exit`,
    stderr: `${filePrefix}stderr`,
  };
  const env = envFile({
    ...secrets,
    ...input.env,
    PORT: String(port),
    RATEL_SECRET_NAMES: Object.keys(secrets).join(","),
  });
  const hidden = [...Object.values(secrets), ...(input.hidden ?? [])];
  const run: Run = { ...input, port, files };
  let ran: Ran;
  let end: { cleaned: boolean; usage: RunUsage | null } = { cleaned: false, usage: null };
  let agentMayRun = false;
  const startedAt = Date.now();
  try {
    const envBody = Buffer.from(env);
    await vm.writeSecretFile({ path: files.env, body: envBody, size: envBody.length });
    const requestBody = Buffer.from(JSON.stringify(input.request));
    await vm.writeFile({ path: files.request, body: requestBody, size: requestBody.length });
    if (!(await imageInVm(vm, run.tag))) {
      const message = `The image ${run.tag} is not in the VM after ${IMAGE_WAIT_S} s.`;
      ran = { answer: fail("no_health", message), durationMs: 0, logs: "" };
    } else {
      agentMayRun = true;
      ran = config.run?.mode === "command" ? await commandMode(vm, run) : await httpMode(vm, run);
    }
  } catch (error) {
    if (!agentMayRun && error instanceof Error) {
      Object.defineProperty(error, BEFORE_CONTAINER, { value: true });
    }
    throw error;
  } finally {
    end = await clean(vm, run, startedAt);
  }
  return {
    answer: redactAnswer(ran.answer, hidden),
    durationMs: ran.durationMs,
    logs: tailOf(redact(ran.logs, hidden)),
    ...end,
  };
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

type Run = ContainerRunInput & {
  port: number;
  files: { env: string; request: string; exit: string; stderr: string };
};
type Ran = { answer: ContainerAnswer; durationMs: number; logs: string };

async function httpMode(vm: VmSession, run: Run): Promise<Ran> {
  const { name, port, tag, timeoutS, files } = run;
  // Docker picks a free host port, so two containers of one VM do not clash.
  const started = await vm.exec({
    command: `docker run -d --name ${name} -p 127.0.0.1::${port} --env-file ${files.env} ${tag}; code=$?; rm -f ${files.env}; [ $code -eq 0 ] || exit $code; docker port ${name} ${port}/tcp | head -n 1`,
    timeoutS: DOCKER_STEP_S,
  });
  if (started.exitCode !== 0) {
    const why = dockerError(started.stderr);
    const answer = fail("no_health", `The container did not start. ${why}`.trim());
    return await ended(vm, run, answer, 0);
  }
  const hostPort = /:(\d+)\s*$/.exec(started.stdout.trim())?.[1];
  if (!hostPort) {
    const answer = fail("no_port", `Docker published no port for $PORT (${port}).`);
    return await ended(vm, run, answer, 0);
  }
  const base = `http://127.0.0.1:${hostPort}`;
  const health = await vm.exec({
    command: [
      `end=$(( $(date +%s) + ${HEALTH_WAIT_S} ))`,
      "last=0",
      // No ";" right after "do": no shell takes it.
      `while [ "$(date +%s)" -lt "$end" ]; do curl -fsS -o /dev/null --max-time 5 ${base}/ratel/health && exit 0`,
      "last=$?",
      `[ "$(docker inspect -f '{{.State.Running}}' ${name} 2>/dev/null)" = true ] || exit ${STOPPED}`,
      "sleep 1",
      "done",
      // curl ends with 7 when nothing listens on the port.
      `[ "$last" = 7 ] && exit ${NOTHING_LISTENS}`,
      "exit 1",
    ].join("; "),
    timeoutS: HEALTH_WAIT_S + SLACK_S,
  });
  if (health.exitCode !== 0) {
    return await ended(vm, run, healthFailure(health.exitCode, port), 0);
  }
  const startedAt = Date.now();
  // The answer goes through `head -c`: the VM never sends more than the cap and a byte. The exit
  // code of curl goes through a file, as a pipe ends with the code of its last command.
  const answered = await vm.exec({
    command: `{ curl -sS --max-time ${timeoutS} -X POST -H 'content-type: application/json' --data-binary @${files.request} -w '\\n%{http_code}' ${base}/ratel/run; echo $? > ${files.exit}; } | head -c ${ANSWER_BYTES}; code=$(cat ${files.exit} 2>/dev/null || echo 1); rm -f ${files.request} ${files.exit}; exit $code`,
    timeoutS: timeoutS + SLACK_S,
  });
  const durationMs = Date.now() - startedAt;
  if (answered.timedOut) {
    return await ended(vm, run, timedOut(timeoutS, "POST /ratel/run"), durationMs);
  }
  if (tooLarge(answered.stdout)) {
    return await ended(vm, run, judgeHttpAnswer(200, answered.stdout), durationMs);
  }
  if (answered.exitCode === CURL_TIMEOUT) {
    return await ended(vm, run, timedOut(timeoutS, "POST /ratel/run"), durationMs);
  }
  if (answered.exitCode !== 0) {
    const message = `POST /ratel/run closed with no answer (curl exit code ${answered.exitCode}).`;
    return await ended(vm, run, fail("no_answer", message), durationMs);
  }
  const cut = answered.stdout.lastIndexOf("\n");
  const status = Number(answered.stdout.slice(cut + 1).trim());
  const body = cut < 0 ? "" : answered.stdout.slice(0, cut);
  return await ended(vm, run, judgeHttpAnswer(status, body), durationMs);
}

/**
 * The request goes on stdin. `docker create` reads the variables, so the file goes before the
 * command runs.
 */
async function commandMode(vm: VmSession, run: Run): Promise<Ran> {
  const { name, tag, timeoutS, config, files } = run;
  const args = (config.run?.command ?? []).map(shellQuote).join(" ");
  const startedAt = Date.now();
  const ran = await vm.exec({
    // stdout goes through `head -c` (the cap and a byte), stderr through a file of which the VM
    // sends the end only.
    command: `docker create -i --name ${name} --env-file ${files.env} ${tag} ${args} >/dev/null; code=$?; rm -f ${files.env}; [ $code -eq 0 ] || exit $code; { timeout ${timeoutS} docker start -ai ${name} < ${files.request} 2> ${files.stderr}; echo $? > ${files.exit}; } | head -c ${ANSWER_BYTES}; code=$(cat ${files.exit} 2>/dev/null || echo 1); tail -c ${SHELL_LOG_BYTES} ${files.stderr} >&2 2>/dev/null; rm -f ${files.request} ${files.exit} ${files.stderr}; exit $code`,
    timeoutS: timeoutS + SLACK_S,
  });
  const durationMs = Date.now() - startedAt;
  const logs = tailOf(ran.stderr, SHELL_LOG_BYTES);
  if (tooLarge(ran.stdout)) {
    return { answer: judgeCommandAnswer(0, ran.stdout), durationMs, logs };
  }
  if (ran.timedOut || ran.exitCode === COMMAND_TIMEOUT || ran.exitCode === null) {
    return { answer: timedOut(timeoutS, "The command"), durationMs, logs };
  }
  return { answer: judgeCommandAnswer(ran.exitCode, ran.stdout), durationMs, logs };
}

/** Waits until Docker has the image. False when it is not there at the end of the wait. */
async function imageInVm(vm: VmSession, tag: string): Promise<boolean> {
  const waited = await vm.exec({
    command: `for i in $(seq 1 ${IMAGE_WAIT_S}); do docker image inspect ${tag} >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1`,
    timeoutS: IMAGE_WAIT_S + SLACK_S,
  });
  return waited.exitCode === 0;
}

/**
 * The error of a Docker command: its `docker:` line, else its last line that is not the help
 * hint. Docker ends each failure with "Run 'docker run --help' for more information".
 */
function dockerError(stderr: string): string {
  const lines = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^Run 'docker [a-z]+ --help'/.test(line));
  const found = lines.find((line) => line.startsWith("docker:")) ?? lines.at(-1) ?? "";
  return found.replace(/^docker:\s*/, "");
}

function healthFailure(exitCode: number | null, port: number): ContainerAnswer {
  if (exitCode === STOPPED) {
    return fail("no_health", "The container stopped before GET /ratel/health answered 200.");
  }
  if (exitCode === NOTHING_LISTENS) {
    return fail("no_port", `Nothing listens on $PORT (${port}) after ${HEALTH_WAIT_S} s.`);
  }
  return fail("no_health", `GET /ratel/health did not answer 200 in ${HEALTH_WAIT_S} s.`);
}

/** The end of an HTTP run: the logs of the container, read before it is removed. */
async function ended(
  vm: VmSession,
  run: Run,
  answer: ContainerAnswer,
  durationMs: number,
): Promise<Ran> {
  const logs = await vm.exec({
    command: `docker logs ${run.name} 2>&1 | tail -c ${SHELL_LOG_BYTES}`,
    timeoutS: DOCKER_STEP_S,
  });
  return { answer, durationMs, logs: logs.stdout };
}

/**
 * Reads what the container used, stops it ({@link STOP_GRACE_S}), then removes it with its anonymous
 * volumes, and the files. A failure is logged: the caller decides about the VM.
 */
async function clean(vm: VmSession, run: Run, startedAt: number) {
  const wallMs = Math.max(1, Date.now() - startedAt);
  try {
    const removed = await vm.exec({
      command: `${readUsage(run.name)}; docker stop -t ${STOP_GRACE_S} ${run.name} >/dev/null 2>&1; docker rm -f -v ${run.name} >/dev/null 2>&1; rm -f ${run.files.env} ${run.files.request} ${run.files.exit} ${run.files.stderr}; true`,
      timeoutS: STOP_GRACE_S + DOCKER_STEP_S,
    });
    return { cleaned: removed.exitCode === 0, usage: usageOf(removed.stdout, wallMs) };
  } catch (error) {
    logger.warn({ err: error }, "container not removed");
    return { cleaned: false, usage: null };
  }
}

/**
 * Prints the peak memory and the CPU time of a container that runs, from its cgroup (v2, with both
 * cgroup drivers of Docker), then the memory and the CPUs of the VM. A container that ended has no
 * cgroup, and the line has two values fewer.
 */
function readUsage(name: string): string {
  return [
    `id=$(docker inspect -f '{{.Id}}' ${name} 2>/dev/null)`,
    'cg=$([ -n "$id" ] && find /sys/fs/cgroup -type d -name "*$id*" 2>/dev/null | head -n 1)',
    `[ -n "$cg" ] && echo $(cat "$cg/memory.peak") $(awk '/^usage_usec/{print $2}' "$cg/cpu.stat") $(awk '/^MemTotal/{print $2}' /proc/meminfo) $(nproc) 2>/dev/null`,
  ].join("; ");
}

function usageOf(line: string, wallMs: number): RunUsage | null {
  const values = line.trim().split(/\s+/).map(Number);
  if (values.length !== 4 || !values.every((value) => value > 0)) return null;
  const [memoryPeakBytes = 0, cpuUs = 0, vmMemoryKb = 0, vmCpus = 0] = values;
  return { memoryPeakBytes, cpuMs: cpuUs / 1000, wallMs, vmMemoryBytes: vmMemoryKb * 1024, vmCpus };
}

function timedOut(timeoutS: number, what: string): ContainerAnswer {
  return fail("timeout", `${what} did not answer in ${timeoutS} s (run.timeoutSeconds).`);
}

function fail(code: string, message: string): ContainerAnswer {
  return { ok: false, error: { code, message } };
}

function redactAnswer(answer: ContainerAnswer, hidden: readonly string[]): ContainerAnswer {
  if (!answer.ok) {
    return { ok: false, error: { ...answer.error, message: redact(answer.error.message, hidden) } };
  }
  return { ok: true, response: redactJson(answer.response, hidden) as typeof answer.response };
}

/** Each text of a JSON value with the secret values replaced. */
export function redactJson(value: unknown, hidden: readonly string[]): unknown {
  if (typeof value === "string") return redact(value, hidden);
  if (Array.isArray(value)) return value.map((item) => redactJson(item, hidden));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactJson(item, hidden)]),
    );
  }
  return value;
}
