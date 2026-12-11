/**
 * The state of the ClickHouse migrations that the gates read (ADR-0025): what the last check of
 * each journal found (`readiness.ts` checks). It lives on `globalThis`, so the bundles of one
 * process (instrumentation, route handlers) see the same. No driver or file access here: the
 * gates in `client.ts` import it.
 */

/** The journal of the telemetry tables (`migrate.ts`). */
export const TELEMETRY_JOURNAL = "ratel_migrations";
/** The journal of the RQL views (`web/src/lib/synthesis/rql/clickhouse/migrate.ts`). */
export const RQL_JOURNAL_TABLE = "ratel_migrations_rql";

/** What a check found for one journal. */
export type JournalReadiness = {
  journal: string;
  /** The files of the folder that the journal lacks. */
  missing: string[];
  /** Why the journal could not be read, when it could not. */
  error?: string;
};

export type ClickHouseReadiness = {
  checkedAt: number;
  journals: JournalReadiness[];
};

export type ReadinessState = {
  /** The folder of each journal the check reads. */
  folders: Map<string, string>;
  readiness?: ClickHouseReadiness;
  checking?: Promise<ClickHouseReadiness>;
  /** The check, once `readiness.ts` has loaded: a gate starts it when the state is old. */
  check?: () => Promise<ClickHouseReadiness>;
};

const KEY = Symbol.for("ratel.clickHouseReadiness");
const RECHECK_MS = 60_000;

export function readinessState(): ReadinessState {
  const holder = globalThis as unknown as Record<symbol, ReadinessState | undefined>;
  holder[KEY] ??= { folders: new Map() };
  return holder[KEY];
}

export function journalsReady(
  readiness: ClickHouseReadiness | undefined,
  journals: readonly string[],
): boolean {
  if (!readiness) return false;
  return journals.every((journal) => {
    const found = readiness.journals.find((candidate) => candidate.journal === journal);
    return Boolean(found && !found.error && found.missing.length === 0);
  });
}

/**
 * Whether the journals given (the telemetry tables by default) hold every file of their folder,
 * as last checked. Not checked yet, or not ready: false, and a check starts in the background
 * when the last one is a minute old.
 */
export function clickHouseMigrated(journals: readonly string[] = [TELEMETRY_JOURNAL]): boolean {
  const current = readinessState();
  const ready = journalsReady(current.readiness, journals);
  if (
    !ready &&
    current.check &&
    !current.checking &&
    (!current.readiness || Date.now() - current.readiness.checkedAt >= RECHECK_MS)
  ) {
    current.check().catch(() => undefined);
  }
  return ready;
}

/** The last check, for `get_clickhouse_sync_status`; undefined before the first. */
export function clickHouseReadiness(): ClickHouseReadiness | undefined {
  return readinessState().readiness;
}

/** Sets the state as a test needs it: both journals complete, or nothing checked yet. */
export function setClickHouseReadinessForTest(ready: boolean): void {
  readinessState().readiness = ready
    ? {
        checkedAt: Date.now(),
        journals: [TELEMETRY_JOURNAL, RQL_JOURNAL_TABLE].map((journal) => ({
          journal,
          missing: [],
        })),
      }
    : undefined;
}
