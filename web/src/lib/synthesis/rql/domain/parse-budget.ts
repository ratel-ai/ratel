/**
 * The parse time each project used in the last window, so that one project's texts cannot take the
 * parse workers from the others. Pure: the caller gives the clock and charges the time of each
 * parse. The count is of one process.
 */

export interface ParseBudgetOptions {
  /** The parse time, in milliseconds, one project can use in one window. */
  budgetMs: number;
  /** The length of the window, in milliseconds. */
  windowMs: number;
  /** The clock, in milliseconds. */
  now: () => number;
  /**
   * The most projects counted at once. When every place is held, the project of the oldest parse
   * is forgotten: a new project is never refused for want of a place.
   */
  maxProjects?: number;
}

/** The parses of one project in the window, oldest first. */
interface Used {
  parses: { at: number; ms: number }[];
  totalMs: number;
}

const DEFAULT_MAX_PROJECTS = 10_000;

/**
 * The entries of one project in a window. A parse joins the last entry when it is less than a
 * bucket later, so the wait it gives is at most one bucket longer than the exact one.
 */
const BUCKETS = 60;

export class ParseBudget {
  private readonly used = new Map<string, Used>();

  constructor(private readonly options: ParseBudgetOptions) {}

  /**
   * How long, in milliseconds, before `project` can parse again: 0 when it has budget left. A
   * project can parse while it has used less than `budgetMs` in the window.
   */
  retryAfterMs(project: string): number {
    const used = this.current(project);
    if (!used || used.totalMs < this.options.budgetMs) return 0;
    let total = used.totalMs;
    for (const parse of used.parses) {
      total -= parse.ms;
      if (total < this.options.budgetMs) {
        return Math.max(1, Math.ceil(parse.at + this.options.windowMs - this.options.now()));
      }
    }
    return 0;
  }

  /** Counts `ms` of parse time for `project`, now. */
  charge(project: string, ms: number): void {
    const now = this.options.now();
    let used = this.current(project);
    if (!used) {
      this.makeRoom();
      used = { parses: [], totalMs: 0 };
    } else {
      // The most recent parse last: the order of the map is the order of the last parse.
      this.used.delete(project);
    }
    // Parses close in time share one entry: a project keeps at most BUCKETS entries.
    const last = used.parses.at(-1);
    if (last && now - last.at < this.options.windowMs / BUCKETS) last.ms += ms;
    else used.parses.push({ at: now, ms });
    used.totalMs += ms;
    this.used.set(project, used);
  }

  /** The projects counted now. */
  get size(): number {
    return this.used.size;
  }

  /** The entries of `project` in the window: at most one for each bucket of the window. */
  parsesOf(project: string): number {
    return this.current(project)?.parses.length ?? 0;
  }

  /** The parses of `project` still in the window, or undefined when it has none. */
  private current(project: string): Used | undefined {
    const used = this.used.get(project);
    if (!used) return undefined;
    const since = this.options.now() - this.options.windowMs;
    while (used.parses.length > 0 && used.parses[0].at <= since) {
      used.totalMs -= used.parses[0].ms;
      used.parses.shift();
    }
    if (used.parses.length > 0) return used;
    this.used.delete(project);
    return undefined;
  }

  /** Drops the projects with no parse in the window, then the oldest, until one more fits. */
  private makeRoom(): void {
    const max = this.options.maxProjects ?? DEFAULT_MAX_PROJECTS;
    if (this.used.size < max) return;
    for (const project of [...this.used.keys()]) this.current(project);
    while (this.used.size >= max) {
      const oldest = this.used.keys().next().value;
      if (oldest === undefined) return;
      this.used.delete(oldest);
    }
  }
}
