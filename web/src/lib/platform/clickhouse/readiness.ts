import type { ClickHouseClient } from "@clickhouse/client";
import { getConfig } from "@/config";
import { type ClickHouseSettings, openClickHouse } from "@/lib/platform/clickhouse/client";
import {
  CLICKHOUSE_MIGRATIONS_DIR,
  JOURNAL_TABLE,
  quoteIdentifier,
  readClickHouseMigrations,
} from "@/lib/platform/clickhouse/migrate";
import {
  type ClickHouseReadiness,
  type JournalReadiness,
  journalsReady,
  readinessState,
} from "@/lib/platform/clickhouse/readiness-state";
import { getLogger } from "@/lib/platform/logger";

/**
 * The check of the ClickHouse migrations (ADR-0025). A failed ClickHouse migration does not stop a
 * deploy: the app goes on with Postgres, and uses ClickHouse only when the journal of each
 * migration folder holds every file of that folder. The dual write and the copy steps need the
 * telemetry tables (`ratel_migrations`); RQL needs those and its views (`ratel_migrations_rql`).
 * A process checks at its start (`checkClickHouseMigrations`), and a gate checks again, at most
 * once a minute, while the state is not ready (`readiness-state.ts`).
 */

/** A folder of migrations and its journal. */
export type ClickHouseMigrationFolder = { folder: string; journal: string };

const current = readinessState();
current.folders.set(JOURNAL_TABLE, current.folders.get(JOURNAL_TABLE) ?? CLICKHOUSE_MIGRATIONS_DIR);
current.check ??= () => checkClickHouseMigrations();

/** Adds a folder the check reads (the RQL views add theirs when their module loads). */
export function registerClickHouseMigrations({ folder, journal }: ClickHouseMigrationFolder): void {
  readinessState().folders.set(journal, folder);
}

/** The files of each folder that its journal lacks; a journal that cannot be read says why. */
export async function readClickHouseReadiness(
  client: ClickHouseClient,
  folders: readonly ClickHouseMigrationFolder[],
  now: number = Date.now(),
): Promise<ClickHouseReadiness> {
  const journals: JournalReadiness[] = [];
  for (const { folder, journal } of folders) {
    const files = readClickHouseMigrations(folder).map((file) => file.name);
    try {
      const result = await client.query({
        query: `SELECT DISTINCT name FROM ${quoteIdentifier(journal)}`,
        format: "JSONEachRow",
      });
      const applied = new Set(((await result.json()) as { name: string }[]).map((row) => row.name));
      journals.push({ journal, missing: files.filter((file) => !applied.has(file)) });
    } catch (error) {
      journals.push({ journal, missing: files, error: errorText(error) });
    }
  }
  return { checkedAt: now, journals };
}

/**
 * Checks the journals of the registered folders on the server of `settings` and keeps the result
 * for the gates. Never throws: a server that cannot be reached is a state that is not ready.
 */
export function checkClickHouseMigrations(
  settings: ClickHouseSettings = getConfig().telemetry.clickhouse,
): Promise<ClickHouseReadiness> {
  const state = readinessState();
  const folders = [...state.folders].map(([journal, folder]) => ({ journal, folder }));
  state.checking ??= (async () => {
    let readiness: ClickHouseReadiness;
    try {
      const client = await openClickHouse(settings);
      try {
        readiness = await readClickHouseReadiness(client, folders);
      } finally {
        await client.close();
      }
    } catch (error) {
      readiness = {
        checkedAt: Date.now(),
        journals: folders.map(({ journal }) => ({ journal, missing: [], error: errorText(error) })),
      };
    }
    state.readiness = readiness;
    if (
      !journalsReady(
        readiness,
        folders.map((folder) => folder.journal),
      )
    ) {
      getLogger("clickhouse").warn(
        {
          journals: readiness.journals.filter(
            (journal) => journal.missing.length > 0 || journal.error,
          ),
        },
        "clickhouse_not_ready",
      );
    }
    return readiness;
  })().finally(() => {
    state.checking = undefined;
  });
  return state.checking;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
