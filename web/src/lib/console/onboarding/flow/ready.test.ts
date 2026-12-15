import assert from "node:assert/strict";
import { test } from "node:test";
import { readyRows, readyTitle } from "./ready";
import { deriveFlow } from "./steps";

const PROJECT = { id: "p-1", name: "support-copilot" };

test("with runs in, a dashboard and an alert: every row is set", () => {
  const flow = deriveFlow(
    { name: "done", traces: "done", dashboards: "done", alert: "done", scorer: "todo" },
    new Set(),
  );
  assert.equal(readyTitle(flow), "You're set");
  assert.deepEqual(
    readyRows(PROJECT, flow).map((row) => [row.id, row.state, row.label]),
    [
      ["project", "done", "Project support-copilot"],
      ["traces", "done", "Your agent's runs are coming in"],
      ["dashboards", "done", "Dashboard added"],
      ["alert", "done", "Alert added"],
    ],
  );
});

test("before the first run the screen says so, with the way back to connect", () => {
  const flow = deriveFlow({ name: "done", traces: "todo", dashboards: "done" }, new Set());
  assert.equal(readyTitle(flow), "Almost there");
  const traces = readyRows(PROJECT, flow).find((row) => row.id === "traces");
  assert.deepEqual(traces, {
    id: "traces",
    state: "waiting",
    label: "Waiting for your agent's first run",
    href: "/onboarding/p-1?step=traces",
    action: "Connect",
  });
});

test("a step the person passed by has no row: the screen is no second checklist", () => {
  const flow = deriveFlow(
    { name: "done", traces: "done", dashboards: "todo", alert: "todo" },
    new Set(["dashboards"]),
  );
  assert.deepEqual(
    readyRows(PROJECT, flow).map((row) => row.id),
    ["project", "traces"],
  );
});

test("an import that still runs shows as waiting, a finished one as set", () => {
  const running = deriveFlow({ name: "done", traces: "todo", backfill: "running" }, new Set());
  assert.deepEqual(
    readyRows(PROJECT, running).find((row) => row.id === "backfill"),
    { id: "backfill", state: "waiting", label: "Importing past runs" },
  );
  const done = deriveFlow({ name: "done", traces: "done", backfill: "done" }, new Set());
  assert.equal(readyRows(PROJECT, done).find((row) => row.id === "backfill")?.state, "done");
});

test("a test trace alone is not the agent: the screen still waits for its first run", () => {
  const flow = deriveFlow({ name: "done", traces: "done", dashboards: "done" }, new Set());
  assert.equal(readyTitle(flow, true), "Almost there");
  const traces = readyRows(PROJECT, flow, true).find((row) => row.id === "traces");
  assert.equal(traces?.state, "waiting");
  assert.equal(traces?.action, "Connect");
});

test("Slack and GitHub are offered on the screen when the install can connect them", () => {
  const flow = deriveFlow(
    { name: "done", traces: "done", slack: "todo", github: "todo" },
    new Set(["github"]),
  );
  assert.deepEqual(
    readyRows(PROJECT, flow).filter((row) => row.state === "offer"),
    [
      {
        id: "slack",
        state: "offer",
        label: "Slack",
        href: "/onboarding/p-1?step=slack",
        action: "Connect",
      },
      {
        id: "github",
        state: "offer",
        label: "GitHub",
        href: "/onboarding/p-1?step=github",
        action: "Connect",
      },
    ],
  );
});

test("a connected one reads as set, and one the install cannot do has no row", () => {
  const flow = deriveFlow({ name: "done", traces: "done", slack: "done" }, new Set());
  const rows = readyRows(PROJECT, flow);
  assert.deepEqual(
    rows.find((row) => row.id === "slack"),
    { id: "slack", state: "done", label: "Slack connected" },
  );
  assert.equal(
    rows.some((row) => row.id === "github"),
    false,
  );
});
