import type { MessagePort, Worker } from "node:worker_threads";

/**
 * Runs a parse in a worker thread and waits for it on the calling thread, at most a deadline.
 * The wait is synchronous, so `compileRql` stays a plain function, and the calling thread is held
 * no longer than the deadline, whatever the text. A parse that passes the deadline is stopped
 * with its worker, and a new worker starts for the next parse.
 *
 * Node only: the compiler runs on the server. The Node modules load at the first parse
 * (`process.getBuiltinModule`), so a browser bundle that imports the compiler and never runs it
 * still builds.
 */

export type WorkerParse<T> =
  | { ok: true; value: T }
  | { ok: false; message: string }
  | { ok: false; timedOut: true }
  /** The worker cannot parse now: the package is missing or does not load. */
  | { ok: false; unavailable: true; message: string };

/** The source of a worker: it reads `workerData.module` and parses with its `entry` function. */
export interface ParseWorkerOptions {
  /** The package the worker loads, resolved from this file or from the working folder. */
  module: string;
  /** The function of the package that parses: `(text, options) => value`. It may throw. */
  entry: string;
  /** The second argument of `entry`. */
  options?: unknown;
  /** How long a new worker may take to load the package before the parse fails. */
  startMs?: number;
  /** How long a text that passed its deadline is refused again with no parse. Default: never. */
  rememberMs?: number;
}

/** The longest wait for a new worker to load the package. It is no input of a caller. */
const DEFAULT_START_MS = 2_000;

/** How long a package that did not load is not tried again: each parse fails at once. */
const RETRY_START_MS = 30_000;

/** The most texts that passed their deadline that a worker remembers. */
const MAX_REMEMBERED = 256;

/** The signal of a worker that has not loaded the package yet. */
const NOT_READY = -1;

/** The signal of a worker that could not load the package. */
const FAILED = -2;

/**
 * A parser in a worker thread. One parse at a time: the wait holds the calling thread. A second
 * worker loads while the first one parses, so a parse stopped at its deadline costs the next one
 * no start.
 */
export class ParseWorker<T> {
  private current: Slot | undefined;
  private spare: Slot | undefined;
  private broken: { message: string; until: number } | undefined;
  /** The texts that passed their deadline, with the time until which they are refused. */
  private readonly timedOut = new Map<string, number>();

  constructor(private readonly options: ParseWorkerOptions) {}

  /**
   * Parses `text` in the worker, or gives `timedOut` when no answer came within `deadlineMs`. With
   * `remember`, a text that passes its deadline is refused at once for `rememberMs`.
   */
  parse(text: string, deadlineMs: number, remember = true): WorkerParse<T> {
    if (this.remembered(text)) return { ok: false, timedOut: true };
    const slot = this.ready();
    if (!slot) {
      return { ok: false, unavailable: true, message: this.broken?.message ?? "no parser" };
    }
    slot.serial += 1;
    const serial = slot.serial;
    slot.port.postMessage({ serial, text });
    const until = performance.now() + Math.max(0, deadlineMs);
    let seen = Atomics.load(slot.signal, 0);
    while (seen !== serial) {
      const left = until - performance.now();
      if (left <= 0) {
        // Stopped with its worker: the spare takes the next parse.
        this.current = undefined;
        stop(slot);
        if (remember) this.remember(text);
        return { ok: false, timedOut: true };
      }
      Atomics.wait(slot.signal, 0, seen, left);
      seen = Atomics.load(slot.signal, 0);
    }
    const { receiveMessageOnPort } = process.getBuiltinModule("node:worker_threads");
    const answer = receiveMessageOnPort(slot.port)?.message as
      | { serial: number; ok: true; value: T }
      | { serial: number; ok: false; message: string }
      | undefined;
    if (!answer || answer.serial !== serial) {
      this.current = undefined;
      stop(slot);
      return { ok: false, unavailable: true, message: "the parser gave no answer" };
    }
    return answer.ok ? { ok: true, value: answer.value } : { ok: false, message: answer.message };
  }

  /**
   * Starts the worker and waits until it has loaded the package, so that a deadline counted
   * after it holds the parse alone. False when it does not start.
   */
  warm(): boolean {
    return this.ready() !== undefined;
  }

  /** Stops both workers. The next parse starts new ones. */
  close(): void {
    for (const slot of [this.current, this.spare]) if (slot) stop(slot);
    this.current = undefined;
    this.spare = undefined;
  }

  /** The worker of the next parse, once it has loaded the package; a spare starts to load. */
  private ready(): Slot | undefined {
    if (this.broken && performance.now() < this.broken.until) return undefined;
    if (!this.current) {
      this.current = this.spare ?? this.start();
      this.spare = undefined;
    }
    if (!this.spare) this.spare = this.start();
    const slot = this.current;
    if (!slot) return undefined;
    if (Atomics.load(slot.signal, 0) === NOT_READY) {
      Atomics.wait(slot.signal, 0, NOT_READY, this.options.startMs ?? DEFAULT_START_MS);
    }
    const state = Atomics.load(slot.signal, 0);
    if (state !== NOT_READY && state !== FAILED) return slot;
    this.fail(
      state === FAILED
        ? `the parser package ${this.options.module} did not load`
        : "the parser did not start in time",
    );
    return undefined;
  }

  /** Stops the workers, and fails each parse at once for `RETRY_START_MS`. */
  private fail(message: string): void {
    this.close();
    this.broken = { message, until: performance.now() + RETRY_START_MS };
    process.emitWarning(`RQL parser: ${message}`);
  }

  private remembered(text: string): boolean {
    const until = this.timedOut.get(text);
    if (until === undefined) return false;
    if (performance.now() < until) return true;
    this.timedOut.delete(text);
    return false;
  }

  private remember(text: string): void {
    if (!this.options.rememberMs) return;
    if (this.timedOut.size >= MAX_REMEMBERED) {
      const oldest = this.timedOut.keys().next().value;
      if (oldest !== undefined) this.timedOut.delete(oldest);
    }
    this.timedOut.set(text, performance.now() + this.options.rememberMs);
  }

  private start(): Slot | undefined {
    const modulePath = resolveModule(this.options.module);
    if (!modulePath) {
      this.fail(`the parser package ${this.options.module} is not installed`);
      return undefined;
    }
    const { MessageChannel, Worker } = process.getBuiltinModule("node:worker_threads");
    const signal = new Int32Array(new SharedArrayBuffer(4));
    Atomics.store(signal, 0, NOT_READY);
    const channel = new MessageChannel();
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        modulePath,
        entry: this.options.entry,
        options: this.options.options,
        signal: signal.buffer,
        port: channel.port2,
      },
      transferList: [channel.port2],
    });
    const slot: Slot = { worker, port: channel.port1, signal, serial: 0 };
    // A worker never keeps the process alive. A worker that fails or exits is dropped before the
    // next parse; a parse it held ends at its deadline.
    worker.unref();
    channel.port1.unref();
    const drop = () => {
      if (this.current === slot) this.current = undefined;
      if (this.spare === slot) this.spare = undefined;
      stop(slot);
    };
    worker.on("error", drop);
    worker.on("exit", drop);
    this.broken = undefined;
    return slot;
  }
}

interface Slot {
  worker: Worker;
  port: MessagePort;
  signal: Int32Array;
  serial: number;
}

function stop(slot: Slot): void {
  void slot.worker.terminate();
  slot.port.close();
}

/**
 * The code of the worker. It loads the package, says it is ready (serial 0) or that it failed
 * (`FAILED`), then answers each
 * text with the result of `entry`: the value, or the message of the error it threw. Each text gets
 * an answer.
 */
const WORKER_SOURCE = `
const { workerData } = require("node:worker_threads");
const signal = new Int32Array(workerData.signal);
let parser;
try {
  parser = require(workerData.modulePath);
} catch {
  Atomics.store(signal, 0, ${FAILED});
  Atomics.notify(signal, 0);
  process.exit(1);
}
const port = workerData.port;
port.on("message", ({ serial, text }) => {
  let answer;
  try {
    answer = { serial, ok: true, value: parser[workerData.entry](text, workerData.options) };
  } catch (error) {
    answer = { serial, ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  try {
    port.postMessage(answer);
  } catch {
    // A value with a method (a lexer token has its own toString) is sent as its plain data.
    try {
      port.postMessage({ serial, ok: true, value: JSON.parse(JSON.stringify(answer.value)) });
    } catch (error) {
      port.postMessage({ serial, ok: false, message: "the parse result cannot be sent" });
    }
  }
  Atomics.store(signal, 0, serial);
  Atomics.notify(signal, 0);
});
Atomics.store(signal, 0, 0);
Atomics.notify(signal, 0);
`;

/**
 * The file of a package: resolved from this file's folder or from the working folder, else the
 * copy that this process has loaded. A server bundle loads an external package under a name of
 * its own (`<name>-<hash>`), so only the loaded copy names its file there.
 */
function resolveModule(name: string): string | undefined {
  const { createRequire } = process.getBuiltinModule("node:module");
  const { join } = process.getBuiltinModule("node:path");
  for (const base of [import.meta.url, join(process.cwd(), "package.json")]) {
    try {
      return createRequire(base).resolve(name);
    } catch {
      // The next base.
    }
  }
  return loadedModuleFile(name, Object.keys(createRequire(import.meta.url).cache));
}

/**
 * The main file of the package `name` among loaded files: the first file in a folder named `name`
 * or `name-<hex>`, resolved to the package's main file. Undefined when none is loaded.
 */
export function loadedModuleFile(name: string, files: readonly string[]): string | undefined {
  const { createRequire } = process.getBuiltinModule("node:module");
  const { sep } = process.getBuiltinModule("node:path");
  const folder = new RegExp(
    `${escapePattern(sep)}${escapePattern(name)}(-[0-9a-f]+)?${escapePattern(sep)}`,
  );
  for (const file of files) {
    const match = folder.exec(file);
    if (!match) continue;
    try {
      return createRequire(import.meta.url).resolve(
        file.slice(0, match.index + match[0].length - 1),
      );
    } catch {
      // The next file.
    }
  }
  return undefined;
}

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
