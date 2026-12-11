/**
 * Build the migrated test database once, before the test processes start. `pretest` runs it, so
 * the files of one `pnpm test` (a CI shard, a local run) load the snapshot and replay no migration.
 */
import { existsSync } from "node:fs";
import { testDatabaseStatements } from "../src/lib/platform/db/test-migrations";
import { migratedSnapshot, snapshotFile } from "../src/lib/platform/db/test-snapshot";

const statements = testDatabaseStatements();
const file = snapshotFile(statements);
if (existsSync(file)) console.log(`[test-db] the snapshot is current: ${file}`);
else await migratedSnapshot(statements);
