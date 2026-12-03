import { randomUUID } from "node:crypto";
import type { UiCommand, UiCommandStore } from "./commands";

/** A `UiCommandStore` in memory, with the Postgres store's rule: only a pending command ends. */
export function createMemoryUiCommandStore(): UiCommandStore & { rows: UiCommand[] } {
  const rows: UiCommand[] = [];
  const find = (id: string) => rows.find((row) => row.id === id);
  return {
    rows,
    async create(input) {
      const row: UiCommand = {
        ...input,
        id: randomUUID(),
        status: "pending",
        result: null,
        error: null,
        createdAt: new Date(),
      };
      rows.push(row);
      return { ...row };
    },
    async get(id) {
      const row = find(id);
      return row ? { ...row } : null;
    },
    async listPending(threadId) {
      return rows.filter((row) => row.threadId === threadId && row.status === "pending");
    },
    async finish(id, outcome) {
      const row = find(id);
      if (!row || row.status !== "pending") return false;
      Object.assign(
        row,
        outcome.ok
          ? { status: "done", result: outcome.result }
          : { status: "failed", error: outcome.error },
      );
      return true;
    },
    async expire(id) {
      const row = find(id);
      if (!row || row.status !== "pending") return false;
      row.status = "expired";
      return true;
    },
  };
}
