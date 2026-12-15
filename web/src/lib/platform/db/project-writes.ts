import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";

/**
 * Lock order between a background job and a project delete (the demo seed's `replaceProject`,
 * the console's `deleteProject`).
 *
 * A delete of a project locks its row first, then deletes every row it owns (the cascade). A job
 * that replaces some of a project's rows (delete, then insert) locks those rows first, then the
 * project row: its insert checks the foreign key, which takes the project row in key-share mode.
 * The two orders meet in a deadlock (seen on CI: PR #825, `platform-quick-start`).
 *
 * So each transaction that a job opens takes the project row in key-share mode before anything
 * else. A delete then waits for the job to end, or the job waits for the delete; never both.
 * Key share does not block an update of the project's other columns, only a delete or a change
 * of its id.
 */

/** What the guard runs its lock on: a transaction's `execute`, which returns the rows. */
interface Executes {
  execute(query: ReturnType<typeof sql>): Promise<{ rows: unknown[] }>;
}

/** The smallest surface the guard needs: drizzle's `transaction`. */
interface Transactional {
  transaction(run: (tx: Executes) => Promise<unknown>, config?: unknown): Promise<unknown>;
}

const scope = new AsyncLocalStorage<string>();

/**
 * Runs `work` as writes for `projectId`: each transaction that a guarded database opens in it
 * takes the project row first. The job runner wraps each job with it.
 */
export function withProjectWrites<T>(projectId: string, work: () => Promise<T>): Promise<T> {
  return scope.run(projectId, work);
}

/** The project whose writes run now, or undefined outside `withProjectWrites`. */
export function currentProjectWrites(): string | undefined {
  return scope.getStore();
}

/**
 * Makes `db.transaction` take the project row in key-share mode first, inside
 * `withProjectWrites`. Outside it, a transaction is as before. A savepoint (`tx.transaction`)
 * is in a transaction that already holds the lock. Returns the same object.
 */
export function guardProjectTransactions<D extends Transactional>(db: D): D {
  const transaction = db.transaction.bind(db);
  const guarded: Transactional["transaction"] = (run, config) =>
    transaction(async (tx) => {
      const projectId = scope.getStore();
      if (projectId) await lockProjectRow(tx, projectId);
      return run(tx);
    }, config);
  db.transaction = guarded as D["transaction"];
  return db;
}

/**
 * Takes the project row in key-share mode until the transaction ends: the lock that the
 * transaction's foreign-key checks take anyway, taken before its first write.
 *
 * A lock that waited on a delete finds no row, also when the deleter created the project again
 * under the same id (the seed's `replaceProject`): the statement reads the row it waited on, and
 * that one is gone. The next statement sees the new row, so a second try locks it. When the
 * project is still gone, nothing is locked and the transaction's own writes fail on the foreign
 * key as before.
 */
async function lockProjectRow(tx: Executes, projectId: string): Promise<void> {
  const lock = sql`select 1 from projects where id = ${projectId}::uuid for key share`;
  const { rows } = await tx.execute(lock);
  if (rows.length === 0) await tx.execute(lock);
}
