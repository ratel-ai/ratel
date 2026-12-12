import assert from "node:assert/strict";
import { test } from "node:test";
import {
  changeOverviewLayout,
  type LayoutDeps,
  type LayoutReader,
  readOverviewHistory,
  readOverviewLayout,
  restoreOverviewLayout,
  undoOverviewChange,
} from "../actions";
import { KEPT_CHANGES, type LayoutRecord, NO_RECORD } from "../domain/history";
import { sameLayout, WIDGET_CATALOG } from "../domain/layout";
import type { OverviewLayoutStore } from "../ports/store";

/** Nightly lane: cases of `actions.test.ts` that `lib/mcp/operations/overview.integration.test.ts` covers. */

const REMOVE = { kind: "remove", widget: "topology" };
const PERSON: LayoutReader = {
  kind: "person",
  projectId: "p1",
  personId: "user_1",
  restricted: false,
};

/** A store in memory that counts its calls. */
function memory() {
  const rows = new Map<string, LayoutRecord>();
  const calls: string[] = [];
  const at = ({ projectId, personId }: { projectId: string; personId: string }) =>
    `${projectId}/${personId}`;
  const store: OverviewLayoutStore = {
    async read(key) {
      calls.push(`read ${at(key)}`);
      return rows.get(at(key)) ?? NO_RECORD;
    },
    async update(key, next) {
      calls.push(`update ${at(key)}`);
      const current = rows.get(at(key)) ?? NO_RECORD;
      const entry = next(current);
      if (!entry) return current;
      const record = {
        layout: entry.layout,
        entries: [{ ...entry, at: new Date() }, ...current.entries].slice(0, KEPT_CHANGES),
      };
      rows.set(at(key), record);
      return record;
    },
  };
  return { store, calls, rows };
}

const deps = (reader: LayoutReader | null, { store }: ReturnType<typeof memory>): LayoutDeps => ({
  reader: async () => reader,
  store: () => store,
  offered: async () => WIDGET_CATALOG,
  dashboardWidget: async () => null,
  source: async () => ({ kind: "web" }),
});

const change = (what: unknown, at: LayoutDeps) => changeOverviewLayout("p1", what, at, null);

async function historyOf(at: LayoutDeps) {
  const history = await readOverviewHistory("p1", at);
  assert.ok(history.ok);
  return history;
}

async function revisionNow(at: LayoutDeps) {
  return (await historyOf(at)).snapshot.revision;
}

const REMOVE_HEALTH = { kind: "remove", widget: "health" };

test("a person's change is what they read next", async () => {
  const at = deps(PERSON, memory());
  const changed = await change(REMOVE, at);
  assert.ok(changed.ok);
  const read = await readOverviewLayout("p1", at);
  assert.ok(read.ok && sameLayout(read.layout, changed.layout));
});

test("each change is an entry: who, where, what and the layout after it", async () => {
  const at = deps(PERSON, memory());
  const first = await change(REMOVE, at);
  const mcp: LayoutDeps = { ...at, source: async () => ({ kind: "mcp", client: "claude-code" }) };
  const second = await change(REMOVE_HEALTH, mcp);
  assert.ok(first.ok && second.ok);
  const { entries, snapshot } = await historyOf(at);
  assert.deepEqual(
    entries.map(({ at: time, ...entry }) => ({ ...entry, timed: time instanceof Date })),
    [
      {
        id: 2,
        kind: "change",
        personId: "user_1",
        source: { kind: "mcp", client: "claude-code" },
        summary: "Removed Health score",
        layout: second.layout,
        current: true,
        readable: true,
        timed: true,
      },
      {
        id: 1,
        kind: "change",
        personId: "user_1",
        source: { kind: "web" },
        summary: "Removed Agents and MCP servers",
        layout: first.layout,
        current: false,
        readable: true,
        timed: true,
      },
    ],
  );
  assert.equal(snapshot.undo, "Removed Health score");
  assert.equal(second.revision, snapshot.revision);
});

test("a change, an undo and a restore on a stale base are refused with what is there now", async () => {
  const db = memory();
  const at = deps(PERSON, db);
  await change(REMOVE, at);
  const base = await revisionNow(at);
  await change(REMOVE_HEALTH, at);
  const before = db.rows.get("p1/user_1");
  const { snapshot } = await historyOf(at);
  for (const stale of [base, "", "0.0"])
    for (const run of [
      () => changeOverviewLayout("p1", { kind: "reset" }, at, stale),
      () => undoOverviewChange("p1", at, stale),
      () => restoreOverviewLayout("p1", 1, at, stale),
    ])
      assert.deepEqual(await run(), { ok: false, reason: "stale", current: snapshot });
  assert.equal(db.rows.get("p1/user_1"), before);
});
