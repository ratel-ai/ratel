import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { MIGRATIONS_DIR } from "@/lib/platform/db/test-support";

/** Migration 0121 (archive marks on `trace_session_issues`): on a database at 0120 with data in it. */

/** The migrations folder as it was at `tag`: its files, and a journal that ends there. */
function folderUpTo(tag: string): string {
  const dir = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
  const path = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(path, "utf8")) as { entries: Array<{ tag: string }> };
  const end = journal.entries.findIndex((entry) => entry.tag === tag);
  assert.ok(end >= 0, tag);
  journal.entries = journal.entries.slice(0, end + 1);
  writeFileSync(path, JSON.stringify(journal));
  return dir;
}

test("0121 follows 0120 in the journal", () => {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"));
  const tags = journal.entries.map((entry: { tag: string }) => entry.tag);
  assert.equal(
    tags.indexOf("0121_session_issue_archive"),
    tags.indexOf("0120_session_issue_findings") + 1,
  );
});

test("0121 applies on a database at 0120: a muted row becomes open with its fix archived, the others are unchanged", async () => {
  const at0120 = folderUpTo("0120_session_issue_findings");
  const client = new PGlite();
  try {
    await migrate(drizzle(client), { migrationsFolder: at0120 });
    await client.exec(`
      insert into projects (id, organization_id, name, slug) values ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 'Test', 'test');
      insert into trace_session_issues (project_id, kind, subject_key, status, severity, occurrences, calls, sessions, tool_ms, args_bytes, window_days, first_seen_at, last_seen_at, updated_at)
        values
          ('11111111-1111-4111-8111-111111111111', 'error_group', 'muted', 'muted', 'high', 3, 3, 2, 0, 0, 30, now(), now(), '2026-11-20T10:00:00Z'),
          ('11111111-1111-4111-8111-111111111111', 'error_group', 'open', 'open', 'high', 3, 3, 2, 0, 0, 30, now(), now(), now()),
          ('11111111-1111-4111-8111-111111111111', 'error_group', 'fixed', 'fixed', 'high', 3, 3, 2, 0, 0, 30, now(), now(), now()),
          ('11111111-1111-4111-8111-111111111111', 'error_group', 'resolved', 'resolved', 'high', 3, 3, 2, 0, 0, 30, now(), now(), now());
    `);
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_DIR });
    const { rows } = await client.query<{
      subject_key: string;
      status: string;
      archived_at: Date | null;
      archived_by: string | null;
      fix_archived_at: Date | null;
    }>(
      "select subject_key, status, archived_at, archived_by, fix_archived_at from trace_session_issues order by subject_key",
    );
    assert.deepEqual(
      rows.map((row) => [
        row.subject_key,
        row.status,
        row.archived_at,
        row.archived_by,
        row.fix_archived_at?.toISOString() ?? null,
      ]),
      [
        ["fixed", "fixed", null, null, null],
        ["muted", "open", null, null, "2026-11-20T10:00:00.000Z"],
        ["open", "open", null, null, null],
        ["resolved", "resolved", null, null, null],
      ],
    );
  } finally {
    await client.close();
    rmSync(at0120, { recursive: true, force: true });
  }
});
