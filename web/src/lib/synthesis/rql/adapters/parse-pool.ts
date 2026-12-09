import type { ParseBudget } from "../domain/parse-budget";
import type { ParserEvent, WorkerParse } from "./parse-worker";

/**
 * A few parse workers shared by every project of the process. A parse waits for a free worker in
 * the queue of its project, and the free workers take the projects in turns: one project's texts
 * never make another project wait behind all of them. Before a parse, and again when its turn
 * comes, a project over its parse-time budget is refused with no parse (`busy`). When a worker cannot
 * parse (it starts, or it did not start), the text is parsed in the server's process
 * (`fallback`): no query fails because the workers are not ready.
 */

export type PoolParse<T> =
  | WorkerParse<T>
  /** No parse: the project used its budget, or the queue is full. Try again after `retryAfterMs`. */
  | { ok: false; busy: true; retryAfterMs: number; reason: "budget" | "queue" };

/** What the pool needs of a worker: one parse at a time, settled by its deadline. */
export interface PoolWorker<T> {
  parse(text: string, deadlineMs: number): Promise<WorkerParse<T>>;
  warm(waitMs?: number): Promise<boolean>;
  close(): void;
}

export interface ParsePoolOptions<T> {
  /** The workers of the pool, made once. */
  workers: number;
  makeWorker: () => PoolWorker<T>;
  /** The most parses that wait for a worker, all projects together. */
  queueMax: number;
  /** The most parses of one project that wait for a worker. */
  queuePerProject: number;
  /** How long a parse waits for a worker before `busy`. */
  queueWaitMs: number;
  /** The parse time of each project in the last minute. */
  budget: ParseBudget;
  /** How long a text that passed its deadline is refused again with no parse. 0: never. */
  rememberMs: number;
  /**
   * Parses a text in the server's process when no worker took it (`unavailable`). The text passed
   * the compiler's guard (`domain/guard.ts`), so its parse time is bounded. Absent: `unavailable`.
   */
  fallback?: (text: string) => WorkerParse<T>;
  /** Told of each parse in the server's process. It must not throw. */
  onEvent?: (event: ParserEvent) => void;
  /** The clock of the pool, in milliseconds. */
  now?: () => number;
}

/** The most texts that passed their deadline that the pool remembers. */
const MAX_REMEMBERED = 256;

interface Job<T> {
  project: string;
  text: string;
  deadlineMs: number;
  remember: boolean;
  inProcess: boolean;
  settle: (parsed: PoolParse<T>) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class ParsePool<T> {
  private readonly idle: PoolWorker<T>[];
  private readonly all: PoolWorker<T>[];
  /** The waiting parses by project. */
  private readonly queues = new Map<string, Job<T>[]>();
  /** The turn at which each waiting project last had a worker: the project of the oldest goes next. */
  private readonly served = new Map<string, number>();
  private turn = 0;
  private waiting = 0;
  /** The texts that passed their deadline, with the time until which they are refused. */
  private readonly timedOut = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly options: ParsePoolOptions<T>) {
    this.all = Array.from({ length: options.workers }, () => options.makeWorker());
    this.idle = [...this.all];
    this.now = options.now ?? (() => performance.now());
  }

  /**
   * Parses `text` for `project` within `deadlineMs`, once a worker is free. With `remember`, a
   * text that passes its deadline is refused at once for `rememberMs`, for every project. With
   * `inProcess` false, a text that no worker can parse is `unavailable`, not parsed in process.
   */
  parse(
    project: string,
    text: string,
    deadlineMs: number,
    remember = true,
    inProcess = true,
  ): Promise<PoolParse<T>> {
    if (this.remembered(text)) return Promise.resolve({ ok: false, timedOut: true });
    const refused = this.overBudget(project);
    if (refused) return Promise.resolve(refused);
    const queue = this.queues.get(project) ?? [];
    if (this.waiting >= this.options.queueMax || queue.length >= this.options.queuePerProject) {
      return Promise.resolve(queueFull(this.options.queueWaitMs));
    }
    return new Promise((settle) => {
      const job: Job<T> = {
        project,
        text,
        deadlineMs,
        remember,
        inProcess,
        settle,
        timer: setTimeout(() => {
          this.leaveQueue(job);
          settle(queueFull(this.options.queueWaitMs));
        }, this.options.queueWaitMs),
      };
      queue.push(job);
      this.queues.set(project, queue);
      this.waiting += 1;
      this.next();
    });
  }

  /**
   * Starts the workers one after the other, each one when the one before is ready, and waits at
   * most `waitMs` for each: on a slow CPU, threads that start together all start late.
   */
  async warm(waitMs?: number): Promise<boolean> {
    let all = true;
    for (const worker of [...this.idle]) all = (await worker.warm(waitMs)) && all;
    return all;
  }

  /** Stops every worker. The next parse starts new ones. */
  close(): void {
    for (const worker of this.all) worker.close();
  }

  /** Gives free workers the next parses, one project after another. */
  private next(): void {
    while (this.idle.length > 0) {
      const job = this.take();
      if (!job) return;
      // Its turn came: the project's earlier parses may have used its budget since it queued.
      const refused = this.overBudget(job.project);
      if (refused) {
        job.settle(refused);
        continue;
      }
      const worker = this.idle.pop() as PoolWorker<T>;
      void this.run(worker, job);
    }
  }

  private async run(worker: PoolWorker<T>, job: Job<T>): Promise<void> {
    const started = this.now();
    let parsed: PoolParse<T>;
    try {
      parsed = await worker.parse(job.text, job.deadlineMs);
    } catch (error) {
      parsed = {
        ok: false,
        unavailable: true,
        message: error instanceof Error ? error.message : String(error),
      };
    }
    const { fallback } = this.options;
    // A text that ended a ready worker with no answer is not parsed again here: it may be the cause.
    if (!parsed.ok && "unavailable" in parsed && !parsed.taken && fallback && job.inProcess) {
      const reason = parsed.message;
      const inProcessAt = this.now();
      parsed = fallback(job.text);
      const parseMs = this.now() - inProcessAt;
      parsed = { ...parsed, parseMs };
      this.options.onEvent?.({ kind: "fallback", reason, project: job.project, parseMs });
    }
    // The time in the parser when the worker answered: a loaded machine's wait for the answer is
    // no parse time. A parse stopped at its deadline, or a worker that ended, counts the wait. A
    // wait for a worker that is not ready is no parse time.
    const answered = "parseMs" in parsed ? parsed.parseMs : "unavailable" in parsed ? 0 : undefined;
    this.options.budget.charge(job.project, answered ?? this.now() - started);
    if (!parsed.ok && "timedOut" in parsed && job.remember) this.remember(job.text);
    this.idle.push(worker);
    job.settle(withoutParseMs(parsed));
    this.next();
  }

  /**
   * The first parse of the project whose turn it is: the waiting project that had a worker least
   * recently, a project that never had one first.
   */
  private take(): Job<T> | undefined {
    let next: { project: string; queue: Job<T>[]; at: number } | undefined;
    for (const [project, queue] of this.queues) {
      const at = this.served.get(project) ?? -1;
      if (!next || at < next.at) next = { project, queue, at };
    }
    if (!next) return undefined;
    const job = next.queue.shift() as Job<T>;
    if (next.queue.length === 0) this.queues.delete(next.project);
    clearTimeout(job.timer);
    this.waiting -= 1;
    this.turn += 1;
    this.served.set(next.project, this.turn);
    // Only the projects that wait need a turn: the others start again as new.
    for (const project of this.served.keys()) {
      if (project !== next.project && !this.queues.has(project)) this.served.delete(project);
    }
    return job;
  }

  private leaveQueue(job: Job<T>): void {
    const queue = this.queues.get(job.project);
    const index = queue?.indexOf(job) ?? -1;
    if (!queue || index < 0) return;
    queue.splice(index, 1);
    if (queue.length === 0) this.queues.delete(job.project);
    this.waiting -= 1;
  }

  private overBudget(project: string): PoolParse<T> | undefined {
    const retryAfterMs = this.options.budget.retryAfterMs(project);
    return retryAfterMs > 0 ? { ok: false, busy: true, retryAfterMs, reason: "budget" } : undefined;
  }

  private remembered(text: string): boolean {
    const until = this.timedOut.get(text);
    if (until === undefined) return false;
    if (this.now() < until) return true;
    this.timedOut.delete(text);
    return false;
  }

  private remember(text: string): void {
    if (!this.options.rememberMs) return;
    if (this.timedOut.size >= MAX_REMEMBERED) {
      const oldest = this.timedOut.keys().next().value;
      if (oldest !== undefined) this.timedOut.delete(oldest);
    }
    this.timedOut.set(text, this.now() + this.options.rememberMs);
  }
}

function withoutParseMs<T>(parsed: PoolParse<T>): PoolParse<T> {
  if (!("parseMs" in parsed)) return parsed;
  const { parseMs: _, ...rest } = parsed;
  return rest;
}

function queueFull<T>(retryAfterMs: number): PoolParse<T> {
  return { ok: false, busy: true, retryAfterMs, reason: "queue" };
}
