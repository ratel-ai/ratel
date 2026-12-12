import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { MIGRATIONS_DIR } from "@/lib/platform/db/test-support";

/** Migration 0135 (`session_issue_findings`): on a fresh database, and on one at 0134 with data in it. */

const TABLES = ["session_issue_findings", "session_issue_judge_calls"];

async function tables(client: PGlite): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    `select table_name as name from information_schema.tables where table_name = any($1) order by 1`,
    [TABLES],
  );
  return rows.map((row) => row.name);
}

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

test("0135 follows 0134, and applies on a fresh database", async () => {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"));
  const tags = journal.entries.map((entry: { tag: string }) => entry.tag);
  assert.equal(
    tags.indexOf("0135_session_issue_findings"),
    tags.indexOf("0134_trace_session_issues") + 1,
  );
  const client = new PGlite();
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_DIR });
  assert.deepEqual(await tables(client), TABLES);
  await client.close();
});

test("0135 applies on a database at 0134 and keeps its session issues", async () => {
  const at0134 = folderUpTo("0134_trace_session_issues");
  const client = new PGlite();
  try {
    await migrate(drizzle(client), { migrationsFolder: at0134 });
    assert.deepEqual(await tables(client), []);
    await client.exec(`
      insert into projects (id, organization_id, name, slug) values ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 'Test', 'test');
      insert into trace_session_issues (project_id, kind, subject_key, severity, occurrences, calls, sessions, tool_ms, args_bytes, window_days, first_seen_at, last_seen_at)
        values ('11111111-1111-4111-8111-111111111111', 'error_group', 'get_order|abc', 'high', 3, 3, 2, 0, 0, 30, now(), now());
    `);
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_DIR });
    assert.deepEqual(await tables(client), TABLES);
    const { rows } = await client.query<{ n: number }>(
      "select count(*)::int as n from trace_session_issues",
    );
    assert.equal(rows[0]?.n, 1);
    // A finding is one row per issue: a second insert for the same issue is refused.
    const finding = `insert into session_issue_findings (project_id, issue_kind, subject_key, facts_hash, verdict, problem, model, judged_at)
      values ('11111111-1111-4111-8111-111111111111', 'error_group', 'get_order|abc', 'h', 'real', 'p', 'm', now())`;
    await client.exec(finding);
    await assert.rejects(client.exec(finding));
    await assert.rejects(
      client.exec(finding.replace("'real'", "'maybe'").replace("get_order|abc", "other")),
    );
  } finally {
    await client.close();
    rmSync(at0134, { recursive: true, force: true });
  }
});
