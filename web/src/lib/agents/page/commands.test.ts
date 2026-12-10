import assert from "node:assert/strict";
import { test } from "node:test";
import { type UiCommandInput, uiCommandRefusal, waitForUiResult } from "./commands";
import { type PageContext, projectPagePath } from "./context";
import { createMemoryUiCommandStore } from "./test-support";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const THREAD = "55555555-5555-4555-8555-555555555555";

const page: PageContext = {
  projectId: PROJECT,
  page: { id: "explore", title: "Explore", path: `/project/${PROJECT}/explore` },
  anchors: ["filters", "time-range", "panel:1"],
  actions: [
    {
      id: "set_time_range",
      title: "Set the time range",
      description: "Show another time range.",
      params: { preset: "1h, 24h, 7d or 30d" },
    },
  ],
};

const go = (target: string): UiCommandInput => ({ kind: "go_to_page", target, params: {} });

test("go_to_page opens only a route of the member's project", () => {
  assert.equal(uiCommandRefusal(go(`/project/${PROJECT}/dashboards`), page, PROJECT), null);
  assert.equal(uiCommandRefusal(go(`/project/${PROJECT}/explore?range=7d`), page, PROJECT), null);
  for (const path of [
    `/project/${OTHER}/explore`,
    "/org/acme/settings",
    "https://evil.test/",
    "//evil.test/x",
    "javascript:alert(1)",
    `/project/${PROJECT}/../${OTHER}`,
    `/project/${PROJECT}x`,
  ]) {
    assert.ok(uiCommandRefusal(go(path), page, PROJECT), path);
  }
});

test("run_page_action runs only an action the page declared, with its declared params", () => {
  const action = (target: string, params: Record<string, unknown>): UiCommandInput => ({
    kind: "run_page_action",
    target,
    params,
  });
  assert.equal(uiCommandRefusal(action("set_time_range", { preset: "7d" }), page, PROJECT), null);
  assert.match(
    uiCommandRefusal(action("delete_everything", {}), page, PROJECT) ?? "",
    /did not declare the action delete_everything\. Its actions: set_time_range/,
  );
  assert.match(
    uiCommandRefusal(action("set_time_range", { script: "fetch()" }), page, PROJECT) ?? "",
    /takes no param script/,
  );
  assert.ok(uiCommandRefusal(action("set_time_range", {}), null, PROJECT), "no page, no action");
});

test("focus and pin take an anchor the page has; a comment has a length", () => {
  const focus = (target: string): UiCommandInput => ({ kind: "focus_element", target, params: {} });
  assert.equal(uiCommandRefusal(focus("panel:1"), page, PROJECT), null);
  assert.match(uiCommandRefusal(focus("widget:9"), page, PROJECT) ?? "", /no element widget:9/);
  assert.ok(uiCommandRefusal(focus("div > script"), page, PROJECT));
  const pin = (text: unknown): UiCommandInput => ({
    kind: "pin_comment",
    target: "filters",
    params: { text },
  });
  assert.equal(uiCommandRefusal(pin("Only production is shown."), page, PROJECT), null);
  assert.ok(uiCommandRefusal(pin(""), page, PROJECT));
  assert.ok(uiCommandRefusal(pin("x".repeat(501)), page, PROJECT));
});

function waitDeps(store: ReturnType<typeof createMemoryUiCommandStore>, onSleep = async () => {}) {
  let clock = 0;
  return {
    store,
    heartbeat: async () => {},
    timeoutMs: 1_000,
    pollMs: 100,
    sleep: async (ms: number) => {
      clock += ms;
      await onSleep();
    },
    now: () => clock,
  };
}

const newCommand = (store: ReturnType<typeof createMemoryUiCommandStore>) =>
  store.create({
    kind: "read_page",
    target: null,
    params: {},
    threadId: THREAD,
    projectId: PROJECT,
    runJobId: THREAD,
  });

test("the browser's result comes back with the page after it, kept only for this project", async () => {
  const store = createMemoryUiCommandStore();
  const command = await newCommand(store);
  const outcome = await waitForUiResult(
    command,
    PROJECT,
    waitDeps(store, async () => {
      await store.finish(command.id, { ok: true, result: { note: "Done.", page } });
    }),
  );
  assert.deepEqual(outcome, { ok: true, note: "Done.", page });
});

test("with no browser, the command expires after the timeout and says so", async () => {
  const store = createMemoryUiCommandStore();
  const command = await newCommand(store);
  const outcome = await waitForUiResult(command, PROJECT, waitDeps(store));
  assert.ok("isError" in outcome);
  assert.equal(outcome.error, "no_browser");
  assert.match(outcome.message, /No page answered in time/);
  assert.equal(store.rows[0]?.status, "expired");
  assert.equal(await store.finish(command.id, { ok: true, result: null }), false);
});

test("a command the page could not run is a failure with the page's reason", async () => {
  const store = createMemoryUiCommandStore();
  const command = await newCommand(store);
  const outcome = await waitForUiResult(
    command,
    PROJECT,
    waitDeps(store, async () => {
      await store.finish(command.id, { ok: false, error: "No element panel:3 on the page." });
    }),
  );
  assert.deepEqual(outcome, {
    isError: true,
    error: "failed",
    message: "No element panel:3 on the page.",
  });
});

test("go_to_page refuses an encoded path that leaves the project", () => {
  for (const path of [
    `/project/${PROJECT}/%2e%2e/%2e%2e/settings`,
    `/project/${PROJECT}/%2E%2E/${OTHER}/explore`,
    `/project/${PROJECT}/.%2e/x`,
    `/project/${PROJECT}/%2e./x`,
    `/project/${PROJECT}/%252e%252e/${OTHER}/explore`,
    `/project/${PROJECT}/..%2f..%2fsettings`,
    `/project/${PROJECT}/..%5c..%5csettings`,
    `/project/${PROJECT}/..\\..\\settings`,
    `/project/${PROJECT}/./../settings`,
    `/project/${PROJECT}/explore\t/../../settings`,
    `/\\evil.test/project/${PROJECT}`,
  ]) {
    assert.ok(uiCommandRefusal(go(path), page, PROJECT), path);
    assert.equal(projectPagePath(path, PROJECT), null, path);
  }
});

test("go_to_page accepts a query with a colon, such as an ISO time or a filter value", () => {
  for (const path of [
    `/project/${PROJECT}/explore?from=2026-12-01T10:00:00Z&to=2026-12-01T12:00:00Z`,
    `/project/${PROJECT}/explore?filter=prop.tier:gold`,
    `/project/${PROJECT}/explore?q=a%2e%2eb#top`,
  ]) {
    assert.equal(uiCommandRefusal(go(path), page, PROJECT), null, path);
    assert.equal(projectPagePath(path, PROJECT), path, path);
  }
});

test("go_to_page opens the Overview at the project's root, the path its page id names", () => {
  // The Overview's page id is "overview", but its route is the project's root.
  assert.equal(projectPagePath(`/project/${PROJECT}/overview`, PROJECT), `/project/${PROJECT}`);
  assert.equal(projectPagePath(`/project/${PROJECT}/overview/`, PROJECT), `/project/${PROJECT}`);
  assert.equal(
    projectPagePath(`/project/${PROJECT}/overview?window=30#top`, PROJECT),
    `/project/${PROJECT}?window=30#top`,
  );
});

test("the wait for the page writes one heartbeat, not one per poll", async () => {
  const store = createMemoryUiCommandStore();
  const command = await newCommand(store);
  let beats = 0;
  await waitForUiResult(command, PROJECT, {
    ...waitDeps(store),
    timeoutMs: 20_000,
    pollMs: 400,
    heartbeat: async () => {
      beats += 1;
    },
  });
  assert.equal(beats, 1);
});
