import assert from "node:assert/strict";
import { test } from "node:test";
import { createComposition } from "@/lib/composition/ports";
import {
  activeNavItemId,
  commandEntries,
  consoleNav,
  flattenNav,
  type NavItem,
  railParts,
  shortcutHref,
} from "./navigation";

/** The `consoleRevamp` rail (FCI-39): Gian's ten entries, decide, investigate, set up. */

const P1 = "11111111-1111-4111-8111-111111111111";
const root = `/project/${P1}`;

type Flags = {
  agentPage?: boolean;
  entityPages?: boolean;
  evalsPage?: boolean;
  sandboxPage?: boolean;
  sentiment?: boolean;
  hallucinations?: boolean;
};

function rail(flags: Flags = {}, projectGroups = createComposition("oss").projectNav) {
  return consoleNav({ projectId: P1, additions: [], projectGroups, revamp: true, ...flags });
}

/** The rail as people read it: each entry, its section heading, and its children. */
function outline(items: readonly NavItem[]) {
  return items.map((item) => ({
    label: item.label,
    ...(item.sectionLabel ? { heading: item.sectionLabel } : {}),
    ...(item.section === "footer" ? { footer: true } : {}),
    ...(item.children ? { children: item.children.map((child) => child.label) } : {}),
  }));
}

function expected(flags: Flags, apis: string[] = []) {
  return [
    { label: "Overview" },
    { label: "Fixes", children: ["To review", "Shipped"] },
    {
      label: "Agent health",
      children: [
        "Issues",
        "Tasks",
        "Self-corrections",
        ...(flags.hallucinations ? ["Hallucinations"] : []),
        ...(flags.sentiment ? ["Sentiment analysis"] : []),
      ],
    },
    { label: "Traces", heading: "Investigate" },
    ...(flags.entityPages ? [{ label: "Agents", children: ["All agents", "MCP servers"] }] : []),
    { label: "Intents", children: ["All intents", "Flows", "Map"] },
    { label: "Dashboards", children: ["All dashboards", "Explore", "Alerts"] },
    ...(flags.evalsPage
      ? [
          {
            label: "Evals",
            heading: "Set up",
            children: ["All evals", "Datasets", ...(flags.sandboxPage ? ["Sandboxes"] : [])],
          },
        ]
      : []),
    {
      label: "Catalog",
      ...(flags.evalsPage ? {} : { heading: "Set up" }),
      children: [
        "Tools",
        "Skills",
        "Prompts",
        "Models",
        "Test a search",
        "Search quality",
        "Adaptive ranking",
        ...apis,
      ],
    },
    { label: "Settings" },
    ...(flags.agentPage ? [{ label: "Ask Ratel", footer: true }] : []),
    { label: "Connect", footer: true },
  ];
}

test("revamp: the sidebar matches Gian's target for every combination of the page flags", () => {
  const keys = ["agentPage", "entityPages", "evalsPage", "sentiment", "hallucinations"] as const;
  for (let mask = 0; mask < 2 ** keys.length; mask++) {
    const flags: Flags = Object.fromEntries(
      keys.map((key, bit) => [key, Boolean(mask & (1 << bit))]),
    );
    for (const sandboxPage of [false, true]) {
      const all = { ...flags, sandboxPage: Boolean(flags.evalsPage) && sandboxPage };
      assert.deepEqual(outline(rail(all)), expected(all), JSON.stringify(all));
    }
  }
});

test("revamp: ten entries at most, footer apart", () => {
  const items = rail({
    agentPage: true,
    entityPages: true,
    evalsPage: true,
    sandboxPage: true,
    sentiment: true,
    hallucinations: true,
  });
  assert.equal(railParts(items).list.length, 10);
});

test("revamp: Sandboxes without evals stands in Set up on its own", () => {
  const labels = outline(rail({ sandboxPage: true })).map(({ label }) => label);
  assert.deepEqual(labels.slice(labels.indexOf("Dashboards") + 1), [
    "Sandboxes",
    "Catalog",
    "Settings",
    "Connect",
  ]);
});

test("revamp: the Cloud APIs children close Catalog, with their jumps", () => {
  const items = rail(
    {},
    createComposition("cloud", { eeComposition: createComposition("oss") }).projectNav,
  );
  assert.deepEqual(outline(items), expected({}, ["Embeddings", "Tool Picker"]));
  assert.equal(shortcutHref(items, "e"), `${root}/models/embeddings`);
  assert.equal(shortcutHref(items, "p"), `${root}/models/tool-picker`);
  assert.equal(activeNavItemId(`${root}/models/embeddings`, items), "project-models/embeddings");
});

test("revamp: every page keeps its URL, and the current page lights its own child", () => {
  const items = rail({
    agentPage: true,
    entityPages: true,
    evalsPage: true,
    sandboxPage: true,
    sentiment: true,
    hallucinations: true,
  });
  const cases: [string, string][] = [
    ["", "overview"],
    ["/insights", "overview"],
    ["/improvement", "fixes-review"],
    ["/improvement/fixes", "fixes-review"],
    ["/improvement/fixes/abc", "fixes-review"],
    ["/improvement/tool-explorer/suggestions", "fixes-review"],
    ["/ship", "ship"],
    ["/health", "health-issues"],
    ["/improvement/health", "health-issues"],
    ["/health/root-causes", "health-issues"],
    ["/tasks", "tasks"],
    ["/health/tasks", "tasks"],
    ["/self-corrections", "self-corrections"],
    ["/health/self-corrections", "self-corrections"],
    ["/health/hallucinations", "health-hallucinations"],
    ["/traces/sentiment", "traces-sentiment"],
    ["/traces", "traces"],
    ["/traces/t1", "traces"],
    ["/agents", "agents-all"],
    ["/agents/planner", "agents-all"],
    ["/mcp", "mcp-servers"],
    ["/intents", "intents-topics"],
    ["/intents/flows", "intents-flows"],
    ["/dashboards", "dashboards-all"],
    ["/scorers/s1", "dashboards-all"],
    ["/explore", "explore"],
    ["/alerts", "alerts"],
    ["/evals", "evals-all"],
    ["/datasets", "datasets"],
    ["/sandboxes", "sandboxes"],
    ["/catalogs", "catalog"],
    ["/catalogs/tools", "catalog-tools"],
    ["/playground", "catalog-test"],
    ["/quality", "quality"],
    ["/calibration", "quality"],
    ["/improvement/match-quality", "quality"],
    ["/improvement/adaptive-ranking", "adaptive-ranking"],
    ["/settings", "settings"],
    ["/runtime-events", "settings"],
    ["/agent", "agent"],
    ["/mcp-setup", "mcp-setup"],
  ];
  for (const [path, id] of cases) {
    assert.equal(activeNavItemId(`${root}${path}`, items), id, path || "/");
  }
});

test("revamp: each g jump still lands on its page", () => {
  const items = rail({ agentPage: true });
  const jumps: [string, string][] = [
    ["o", root],
    ["h", `${root}/health`],
    ["t", `${root}/traces`],
    ["c", `${root}/catalogs`],
    ["i", `${root}/intents`],
    ["f", `${root}/improvement/fixes`],
    ["q", `${root}/quality`],
    ["a", `${root}/improvement/adaptive-ranking`],
    ["w", `${root}/tasks`],
    ["l", `${root}/ship`],
    ["s", `${root}/settings`],
    ["k", `${root}/agent`],
  ];
  for (const [key, href] of jumps) assert.equal(shortcutHref(items, key), href, key);
  const keys = flattenNav(items).flatMap((item) => (item.shortcut ? [item.shortcut] : []));
  assert.equal(new Set(keys).size, keys.length);
});

test("revamp: ⌘K lists each page once, under its new name", () => {
  const entries = commandEntries({
    items: rail({ agentPage: true, entityPages: true, sentiment: true }),
    projectId: P1,
    projects: [],
    pathname: root,
  });
  const label = (path: string) => entries.find((entry) => entry.href === `${root}${path}`)?.label;
  assert.equal(label("/improvement/fixes"), "Fixes");
  assert.equal(label("/ship"), "Shipped");
  assert.equal(label("/quality"), "Search quality");
  assert.equal(label("/agent"), "Ask Ratel");
  assert.equal(label("/mcp-setup"), "Connect");
  assert.equal(label("/health"), "Agent health");
  assert.equal(label("/mcp"), "MCP servers");
  assert.equal(label("/improvement"), undefined);
  assert.equal(
    entries.find((entry) => entry.href === `${root}/calibration`)?.group,
    "Search quality",
  );
  const labels = entries.map((entry) => entry.label);
  assert.ok(!labels.includes("Improvements"));
  assert.ok(!labels.includes("Ship"));
});

test("revamp: the tour's anchors keep their items", () => {
  const ids = new Set(flattenNav(rail()).map(({ id }) => id));
  for (const id of ["overview", "health", "traces", "catalog", "quality"])
    assert.ok(ids.has(id), id);
});

test("revamp: no two entries of the list share a glyph", () => {
  const icons = rail({
    agentPage: true,
    entityPages: true,
    evalsPage: true,
    sentiment: true,
    hallucinations: true,
  }).map(({ icon }) => icon);
  assert.equal(new Set(icons).size, icons.length);
});

test("revamp: Fixes is a hammer, Shipped a checked package, Ask Ratel a speech bubble", () => {
  const items = flattenNav(rail({ agentPage: true }));
  const icon = (id: string) => items.find((item) => item.id === id)?.icon;
  assert.equal(icon("fixes"), "fixes");
  assert.equal(icon("ship"), "shipped");
  assert.equal(icon("agent"), "ask");
});

test("revamp off: the organization rail does not change", () => {
  const organization = (revamp: boolean) =>
    consoleNav({ projectId: undefined, organizationSlug: "acme", additions: [], revamp });
  assert.deepEqual(organization(true), organization(false));
});
