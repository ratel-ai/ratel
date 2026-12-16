import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { mcpLayoutReader } from "@/lib/mcp/operations/overview";
import { PROJECT_ID } from "@/lib/readings/trace-signals/signals/integration-support";
import { loadFocusedOverview } from "@/lib/views/home/focused-load";
import {
  changeOverviewLayout,
  readOverviewHistory,
  readOverviewLayout,
} from "@/lib/views/overview-layout/actions";
import { DEFAULT_LAYOUT } from "@/lib/views/overview-layout/domain/layout";
import { webLayoutReader } from "@/lib/views/overview-layout/readers";
import { overviewLayouts } from "@/lib/views/overview-layout/schema";

import {
  ANA,
  dataOf,
  KEY,
  NOW,
  ORGANIZATION,
  PROJECT,
  person,
  refusal,
  setup,
  webDeps,
} from "./overview.test-support";

/** The Overview over MCP: the layout of one person, its history, and who may change it. */

test("a person's OAuth id and session id are one person, and no other", async () => {
  const web = await webDeps(undefined as never, "user_ana").reader(PROJECT_ID);
  assert.deepEqual(await mcpLayoutReader(ANA, async () => false)(PROJECT_ID), web);
  assert.notDeepEqual(
    await mcpLayoutReader(person("user_ben"), async () => false)(PROJECT_ID),
    web,
  );
});

test("an OAuth session changes the layout, and get_overview and the web read the same one", async () => {
  const { call, web, db } = await setup();
  await call("change_overview_layout", { change: "remove", widget: "topology" });
  const changed = dataOf(
    await call("change_overview_layout", { change: "move", widget: "attention", x: 0, y: 0 }),
  );
  const overview = dataOf(await call("get_overview"));
  assert.deepEqual(overview.layout, { of: "person", ...changed.layout });
  assert.equal(overview.topology, null, "a removed widget has no data");
  assert.equal(overview.layout.widgets[0].id, "attention");

  const read = await readOverviewLayout(PROJECT_ID, web);
  assert.ok(read.ok);
  const page = await loadFocusedOverview({
    project: PROJECT,
    organization: ORGANIZATION,
    window: 7,
    now: NOW,
    layout: read.layout,
    db,
  });
  assert.deepEqual(
    page.layout.map(({ id, removed }) => [id, removed]),
    overview.layout.widgets.map(({ id, removed }: { id: string; removed: boolean }) => [
      id,
      removed,
    ]),
  );

  // And back: a change on the web is what the agent reads.
  await changeOverviewLayout(PROJECT_ID, { kind: "reset" }, web, null);
  const after = dataOf(await call("get_overview"));
  assert.ok(after.layout.widgets.every(({ removed }: { removed: boolean }) => !removed));
  assert.equal(dataOf(await call("get_overview", {}, person("user_ben"))).layout.widgets.length, 5);
});

test("a layout this build cannot read is refused a change, and reset replaces it", async () => {
  const { call, db, store } = await setup();
  const key = { projectId: PROJECT_ID, personId: "user_ana" };
  await db.insert(overviewLayouts).values({ ...key, layout: { version: 2 }, updatedAt: NOW });
  const remove = { change: "remove", widget: "topology" };
  assert.deepEqual(refusal(await call("change_overview_layout", remove)), [
    "forbidden",
    "unreadable",
  ]);
  assert.deepEqual(await store().read(key), { layout: { version: 2 }, entries: [] });
  assert.ok((await call("change_overview_layout", { change: "reset" })).ok);
  assert.ok((await call("change_overview_layout", remove)).ok);
});

test("an agent lists the changes, undoes and restores, and the web shows the result", async () => {
  const { call, web } = await setup();
  const none = dataOf(await call("list_overview_changes"));
  assert.deepEqual([none.changes, none.layout.undoTakesBack], [[], null]);
  await changeOverviewLayout(PROJECT_ID, { kind: "remove", widget: "metrics" }, web, null);
  await call("change_overview_layout", { change: "remove", widget: "topology" });
  const listed = dataOf(await call("list_overview_changes"));
  assert.deepEqual(
    listed.changes.map(
      // biome-ignore lint/suspicious/noExplicitAny: a tool's JSON answer.
      ({ id, what, source, client, author, current }: any) => [
        id,
        what,
        source,
        client,
        author.personId,
        current,
      ],
    ),
    [
      [2, "Removed Agents and MCP servers", "mcp", "claude-code", "user_ana", true],
      [1, "Removed Metrics", "web", undefined, "user_ana", false],
    ],
  );
  assert.equal(listed.layout.undoTakesBack, "Removed Agents and MCP servers");
  assert.ok(listed.changes[0].at && listed.changes[0].layout.widgets.length === 5);
  const removedIn = ({ layout }: { layout: { widgets: { removed: boolean }[] } }) =>
    layout.widgets.filter(({ removed }) => removed).length;
  assert.deepEqual(listed.changes.map(removedIn), [2, 1], "the layout after each change");
  assert.equal(dataOf(await call("get_overview")).layout.revision, listed.layout.revision);

  const { revision } = listed.layout;
  const undone = dataOf(await call("undo_overview_change", { revision }));
  assert.equal(undone.changed, "Took back: Removed Agents and MCP servers");
  const stale = ["conflict", "stale"];
  assert.deepEqual(refusal(await call("undo_overview_change", { revision })), stale);
  assert.deepEqual(
    refusal(await call("restore_overview_layout", { changeId: 2, revision })),
    stale,
  );
  assert.deepEqual(
    refusal(await call("change_overview_layout", { change: "reset", revision })),
    stale,
  );
  const restored = dataOf(
    await call("restore_overview_layout", { changeId: 2, revision: undone.layout.revision }),
  );
  const onWeb = await readOverviewHistory(PROJECT_ID, web);
  assert.ok(onWeb.ok);
  assert.equal(onWeb.snapshot.revision, restored.layout.revision);
  assert.deepEqual(
    onWeb.entries.map(({ kind, source }) => [kind, source.kind]),
    [
      ["restore", "mcp"],
      ["undo", "mcp"],
      ["change", "mcp"],
      ["change", "web"],
    ],
  );
  assert.deepEqual(
    onWeb.snapshot.layout
      .filter(({ removed }) => removed)
      .map(({ id }) => id)
      .toSorted(),
    ["metrics", "topology"],
  );
  // And a page that was open before them is refused.
  for (const base of [revision, ""]) {
    const page = await changeOverviewLayout(PROJECT_ID, { kind: "reset" }, web, base);
    assert.deepEqual(page, { ok: false, reason: "stale", current: onWeb.snapshot });
  }
  assert.equal(
    refusal(
      await call("restore_overview_layout", { changeId: 99, revision: restored.layout.revision }),
    )?.[0],
    "invalid_params",
  );
});

test("the history, undo and restore are refused to an API key, a support session and a stranger", async () => {
  let restricted = false;
  const { call } = await setup({ restricted: async () => restricted });
  await call("change_overview_layout", { change: "remove", widget: "metrics" });
  const { revision } = dataOf(await call("list_overview_changes")).layout;
  const calls = [
    ["list_overview_changes", {}],
    ["undo_overview_change", { revision }],
    ["restore_overview_layout", { changeId: 1, revision }],
  ] as const;
  const stranger: McpAuthContext = { ...(ANA as { kind: "oauth" }), memberships: [] } as never;
  for (const [id, params] of calls) {
    assert.deepEqual(refusal(await call(id, params, KEY)), ["forbidden", "api_key"], id);
    assert.equal(refusal(await call(id, params, stranger))?.[0], "not_found", id);
    restricted = true;
    assert.deepEqual(refusal(await call(id, params)), ["forbidden", "support_session"], id);
    restricted = false;
  }
  assert.deepEqual(dataOf(await call("list_overview_changes", {}, person("user_ben"))).changes, []);
  assert.equal(dataOf(await call("list_overview_changes")).changes.length, 1);
});

test("the history's own view is drawn from the same entries, and undo draws the Overview", async () => {
  const { call } = await setup();
  await call("change_overview_layout", { change: "remove", widget: "metrics" });
  const listed = await call("list_overview_changes", {}, ANA, true);
  assert.ok(listed.ok);
  // biome-ignore lint/suspicious/noExplicitAny: the view's JSON.
  const view = listed.view as any;
  assert.equal(view.kind, "overview-history");
  assert.deepEqual(
    view.entries.map(({ summary }: { summary: string }) => summary),
    dataOf(listed).changes.map(({ what }: { what: string }) => what),
  );
  assert.deepEqual(
    view.entries.map(({ readable }: { readable: boolean }) => readable),
    [true],
  );
  const { revision } = dataOf(listed).layout;
  const undone = await call("undo_overview_change", { revision }, ANA, true);
  assert.ok(undone.ok && undone.view?.kind === "overview");
});

test("a low-confidence score says so to an agent too", async () => {
  const lowConfidence = { turns: 12, firmsUpAt: 50 };
  const { call } = await setup({
    loadOverview: async (input) => {
      const data = await loadFocusedOverview(input);
      const card = { kind: "score", score: { value: 80 }, early: false, lowConfidence, lost: [] };
      return { ...data, health: { href: "/", windowDays: 7, card } } as never;
    },
  });
  assert.deepEqual(dataOf(await call("get_overview")).health.lowConfidence, lowConfidence);
});

test("without a range, get_overview reads the page's 30 days", async () => {
  const { call } = await setup();
  const overview = dataOf(await call("get_overview"));
  assert.equal(overview.range, "30d");
  assert.equal(overview.href, `/project/${PROJECT_ID}`);
});

test("the numbers are the web loader's, for both ranges", async () => {
  const { call, db } = await setup();
  for (const [range, window] of [
    ["7d", 7],
    ["30d", 30],
  ] as const) {
    const overview = dataOf(await call("get_overview", { range }));
    const page = await loadFocusedOverview({
      project: PROJECT,
      organization: ORGANIZATION,
      window,
      now: NOW,
      db,
    });
    assert.ok(page.metrics && page.metrics !== "failed");
    assert.ok(page.topology && page.topology !== "failed");
    assert.equal(overview.metrics.runs, page.metrics.traces.count);
    assert.equal(overview.metrics.failedRuns, page.metrics.traces.errorCount);
    assert.equal(overview.metrics.medianDurationMs, page.metrics.traces.p50DurationMs);
    assert.equal(overview.metrics.spendUsd, page.metrics.traces.costUsd);
    assert.deepEqual(overview.metrics.sdk.current, page.metrics.sdk?.current);
    assert.deepEqual(
      overview.attention.rows.map(({ key }: { key: string }) => key),
      page.attention?.items.map(({ key }) => key),
    );
    assert.equal(overview.topology.nodes.length, page.topology.nodes.length);
    assert.deepEqual(overview.topology.leftOut, page.topology.omitted);
    assert.equal(overview.health.href, page.health?.href);
  }
});

test("an API key reads the default layout and cannot change one", async () => {
  const { call, web } = await setup();
  await call("change_overview_layout", { change: "remove", widget: "health" });
  const overview = dataOf(await call("get_overview", {}, KEY));
  assert.equal(overview.layout.of, "default");
  assert.ok(overview.layout.widgets.every(({ removed }: { removed: boolean }) => !removed));
  const refused = await call("change_overview_layout", { change: "reset" }, KEY);
  assert.deepEqual(refusal(refused), ["forbidden", "api_key"]);
  assert.match(refused.ok ? "" : refused.message, /Sign in to the MCP server as a person/);
  const read = await readOverviewLayout(PROJECT_ID, web);
  assert.ok(read.ok && read.layout.some(({ removed }) => removed), "nothing was reset");
});

test("a support session reads the default on both surfaces and cannot change, and the stored layout stays", async () => {
  let restricted = false;
  const { call, store, web } = await setup({ restricted: async () => restricted });
  await call("change_overview_layout", { change: "remove", widget: "topology" });
  const key = { projectId: PROJECT_ID, personId: "user_ana" };
  const personal = await store().read(key);
  assert.ok(personal);

  restricted = true;
  const overview = dataOf(await call("get_overview"));
  assert.equal(overview.layout.of, "default");
  assert.ok(overview.topology, "the default shows the topology");
  const support = {
    ...web,
    reader: webLayoutReader({
      scope: async (id) => ({ project: { id }, user: { externalId: "user_ana" } }),
      restricted: async () => true,
    }),
  };
  assert.deepEqual(await readOverviewLayout(PROJECT_ID, support), {
    ok: true,
    layout: DEFAULT_LAYOUT,
    revision: "0.0",
    undo: null,
  });
  assert.deepEqual(
    refusal(await call("change_overview_layout", { change: "remove", widget: "health" })),
    ["forbidden", "support_session"],
  );
  assert.deepEqual(await changeOverviewLayout(PROJECT_ID, { kind: "reset" }, support, null), {
    ok: false,
    reason: "support_session",
  });
  assert.deepEqual(await store().read(key), personal);

  restricted = false;
  assert.equal(dataOf(await call("get_overview")).layout.of, "person");
  assert.equal(dataOf(await call("get_overview")).topology, null);
});

test("somebody without access to the project gets not_found for both", async () => {
  const { call } = await setup();
  const stranger: McpAuthContext = { ...(ANA as { kind: "oauth" }), memberships: [] } as never;
  for (const [id, params] of [
    ["get_overview", {}],
    ["change_overview_layout", { change: "reset" }],
  ] as const)
    assert.deepEqual(refusal(await call(id, params, stranger))?.[0], "not_found", id);
});

test("a change that misses a parameter says which", async () => {
  const { call } = await setup();
  const result = await call("change_overview_layout", { change: "move", widget: "health" });
  assert.equal(refusal(result)?.[0], "invalid_params");
  assert.match(result.ok ? "" : result.message, /needs these parameters: x, y/);
});

test("the agent's cards are in the overview data, never a widget of its layout", async () => {
  const { call } = await setup();
  const page = dataOf(await call("get_overview"));
  assert.equal(page.needsYou.count, 0);
  assert.deepEqual(page.needsYou.cards, []);
  assert.ok(!page.layout.widgets.some(({ id }: { id: string }) => id === "needs_you"));
  const added = await call("change_overview_layout", { change: "add", widget: "needs_you" });
  assert.equal(added.ok, false);
});
