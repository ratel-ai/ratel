import assert from "node:assert/strict";
import { test } from "node:test";
import { createComposition } from "@/lib/composition/ports";
import {
  activeNavItemId,
  commandEntries,
  consoleNav,
  entryHref,
  findProject,
  flattenNav,
  ONBOARDING_ROUTE,
  organizationRoot,
  organizationSlugFromPath,
  projectIdFromPath,
  projectRoot,
  railParts,
  shellOrganization,
  shortcutHref,
  switchProjectHref,
  visibleOrganizationNav,
} from "./navigation";
import { searchCommands } from "./scope/command-search";

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const PROJECTS = [
  { id: P1, name: "One" },
  { id: P2, name: "Two" },
];

test("project URLs are rooted at /project/<id>, encoded", () => {
  assert.equal(projectRoot(P1), `/project/${P1}`);
  assert.equal(projectRoot("a b/c"), "/project/a%20b%2Fc");
});

test("the project id is read back from the path", () => {
  assert.equal(projectIdFromPath(`/project/${P1}`), P1);
  assert.equal(projectIdFromPath(`/project/${P1}/catalog/tools`), P1);
  assert.equal(projectIdFromPath("/project/a%20b"), "a b");
  assert.equal(projectIdFromPath("/project/%E0%A4%A"), "%E0%A4%A");
  assert.equal(projectIdFromPath("/"), undefined);
  assert.equal(projectIdFromPath("/admin"), undefined);
});

test("with a project, the rail links every core destination to that project", () => {
  const items = consoleNav({ projectId: P1, additions: [] });
  assert.deepEqual(
    items.map(({ id, href }) => ({ id, href })),
    [
      { id: "overview", href: `/project/${P1}` },
      { id: "dashboards", href: `/project/${P1}/dashboards` },
      { id: "explore", href: `/project/${P1}/explore` },
      { id: "health", href: `/project/${P1}/health` },
      { id: "traces", href: `/project/${P1}/traces` },
      { id: "alerts", href: `/project/${P1}/alerts` },
      { id: "tasks", href: `/project/${P1}/tasks` },
      { id: "intents", href: `/project/${P1}/intents` },
      { id: "self-corrections", href: `/project/${P1}/self-corrections` },
      { id: "improvements", href: `/project/${P1}/improvement` },
      { id: "ship", href: `/project/${P1}/ship` },
      { id: "catalog", href: `/project/${P1}/catalogs` },
      { id: "mcp-setup", href: `/project/${P1}/mcp-setup` },
      { id: "agent", href: `/project/${P1}/agent` },
      { id: "settings", href: `/project/${P1}/settings` },
    ],
  );
  assert.equal(items.find(({ id }) => id === "health")?.children, undefined);
  const intents = items.find(({ id }) => id === "intents");
  assert.deepEqual(
    intents?.children?.map(({ id, href }) => ({ id, href })),
    [
      { id: "intents-topics", href: `/project/${P1}/intents` },
      { id: "intents-flows", href: `/project/${P1}/intents/flows` },
      { id: "intents-map", href: `/project/${P1}/intents/map` },
    ],
  );
  const improvements = items.find(({ id }) => id === "improvements");
  assert.deepEqual(
    improvements?.children?.map(({ id, href }) => ({ id, href })),
    [
      { id: "fixes", href: `/project/${P1}/improvement/fixes` },
      { id: "quality", href: `/project/${P1}/quality` },
      { id: "adaptive-ranking", href: `/project/${P1}/improvement/adaptive-ranking` },
    ],
  );
  const catalog = items.find(({ id }) => id === "catalog");
  assert.deepEqual(
    catalog?.children?.map(({ id, href }) => ({ id, href })),
    [
      { id: "catalog-tools", href: `/project/${P1}/catalogs/tools` },
      { id: "catalog-skills", href: `/project/${P1}/catalogs/skills` },
      { id: "catalog-prompts", href: `/project/${P1}/catalogs/prompts` },
      { id: "catalog-models", href: `/project/${P1}/catalogs/models` },
      { id: "catalog-test", href: `/project/${P1}/playground` },
    ],
  );
});

test("without a project, project-scoped destinations are absent, not disabled", () => {
  assert.deepEqual(consoleNav({ projectId: undefined, additions: [] }), []);
});

test("outside a project, the organization rail lists its projects page", () => {
  assert.equal(organizationRoot("local operator"), "/org/local%20operator");
  assert.equal(organizationSlugFromPath("/org/acme"), "acme");
  assert.equal(organizationSlugFromPath("/org/acme/settings"), "acme");
  assert.equal(organizationSlugFromPath(`/project/${P1}`), undefined);
  const items = consoleNav({ projectId: undefined, organizationSlug: "acme", additions: [] });
  assert.deepEqual(
    items.map(({ id, href }) => ({ id, href })),
    [
      { id: "projects", href: "/org/acme" },
      { id: "integrations", href: "/org/acme/mcp" },
      { id: "org-settings", href: "/org/acme/settings" },
    ],
  );
  assert.equal(activeNavItemId("/org/acme", items), "projects");
  assert.equal(activeNavItemId("/org/acme/mcp", items), "integrations");
  assert.equal(activeNavItemId("/org/acme/settings", items), "org-settings");
  // An edition's organization pages sit right after Projects, with their own icons.
  const cloud = consoleNav({
    projectId: undefined,
    organizationSlug: "acme",
    additions: [],
    organizationAdditions: [
      { path: "team", label: "Members" },
      { path: "billing", label: "Billing", icon: "billing" },
    ],
  });
  assert.deepEqual(
    cloud.map(({ id, href }) => ({ id, href })),
    [
      { id: "projects", href: "/org/acme" },
      { id: "org-team", href: "/org/acme/team" },
      { id: "org-billing", href: "/org/acme/billing" },
      { id: "integrations", href: "/org/acme/mcp" },
      { id: "org-settings", href: "/org/acme/settings" },
    ],
  );
  assert.equal(activeNavItemId("/org/acme/team", cloud), "org-team");
  assert.deepEqual(
    cloud
      .filter(({ id }) => id.startsWith("org-") && id !== "org-settings")
      .map(({ icon }) => icon),
    ["members", "billing"],
  );
  // Inside a project the rail is the project's, even when the organization is known.
  assert.deepEqual(
    consoleNav({ projectId: P1, organizationSlug: "acme", additions: [] }).map(({ id }) => id),
    [
      "overview",
      "dashboards",
      "explore",
      "health",
      "traces",
      "alerts",
      "tasks",
      "intents",
      "self-corrections",
      "improvements",
      "ship",
      "catalog",
      "mcp-setup",
      "agent",
      "settings",
    ],
  );
});

test("composition additions follow the core destinations with stable ids", () => {
  const additions = [{ href: "/admin", label: "Admin" }];
  const withProject = consoleNav({ projectId: P1, additions });
  const without = consoleNav({ projectId: undefined, additions });
  assert.deepEqual(withProject.at(-1), {
    id: "edition:/admin",
    href: "/admin",
    label: "Admin",
    icon: "edition",
    section: "edition",
  });
  assert.equal(withProject.length, 16);
  assert.deepEqual(
    without.map(({ id }) => id),
    ["edition:/admin"],
  );
});

test("the OSS composition adds no destination", () => {
  const oss = createComposition("oss");
  const items = consoleNav({
    projectId: P1,
    additions: oss.nav,
    projectGroups: oss.projectNav,
  });
  assert.deepEqual(
    items.map(({ id }) => id),
    [
      "overview",
      "dashboards",
      "explore",
      "health",
      "traces",
      "alerts",
      "tasks",
      "intents",
      "self-corrections",
      "improvements",
      "ship",
      "catalog",
      "mcp-setup",
      "agent",
      "settings",
    ],
  );
  assert.deepEqual(
    items.flatMap(({ sectionLabel }) => (sectionLabel ? [sectionLabel] : [])),
    ["Monitor", "Insights", "Improve", "Ship"],
  );
});

test("an edition's project group sits between the core pages and Settings, under its label", () => {
  const items = consoleNav({
    projectId: P1,
    additions: [],
    projectGroups: [
      {
        id: "apis",
        label: "APIs",
        items: [
          { path: "models/embeddings", label: "Embeddings", icon: "embeddings", shortcut: "e" },
          { path: "models/tool-picker", label: "Tool Picker" },
        ],
      },
    ],
  });
  assert.deepEqual(
    items.map(
      ({ id, section, sectionLabel }) => `${section ?? "main"}:${id}:${sectionLabel ?? ""}`,
    ),
    [
      "group:monitor:overview:Monitor",
      "group:monitor:dashboards:",
      "group:monitor:explore:",
      "group:monitor:health:",
      "group:monitor:traces:",
      "group:monitor:alerts:",
      "group:insights:tasks:Insights",
      "group:insights:intents:",
      "group:insights:self-corrections:",
      "group:improve:improvements:Improve",
      "group:ship:ship:Ship",
      "group:apis:project-models/embeddings:APIs",
      "group:apis:project-models/tool-picker:",
      "settings:catalog:",
      "footer:mcp-setup:",
      "settings:agent:",
      "settings:settings:",
    ],
  );
  const [embeddings, toolPicker] = items.filter(({ section }) => section === "group:apis");
  assert.equal(embeddings.href, `/project/${P1}/models/embeddings`);
  assert.equal(embeddings.icon, "embeddings");
  assert.equal(toolPicker.icon, "edition");
  assert.equal(shortcutHref(items, "e"), `/project/${P1}/models/embeddings`);
  assert.equal(
    activeNavItemId(`/project/${P1}/models/embeddings`, items),
    "project-models/embeddings",
  );
  // The organization rail never shows a project group.
  assert.deepEqual(
    consoleNav({
      projectId: undefined,
      organizationSlug: "acme",
      additions: [],
      projectGroups: [{ id: "apis", label: "APIs", items: [{ path: "x", label: "X" }] }],
    }).map(({ id }) => id),
    ["projects", "integrations", "org-settings"],
  );
});

test("an edition's group placed in setup is one collapsible row between Catalog and Settings (upstream's APIs row)", () => {
  const items = consoleNav({
    projectId: P1,
    additions: [],
    projectGroups: [
      {
        id: "apis",
        label: "APIs",
        row: { in: "setup", icon: "apis", keywords: ["hosted apis"] },
        items: [
          { path: "models/embeddings", label: "Embeddings", icon: "embeddings", shortcut: "e" },
          { path: "models/tool-picker", label: "Tool Picker", keywords: ["routing"] },
        ],
      },
    ],
  });
  assert.deepEqual(
    items.map(
      ({ id, section, sectionLabel }) => `${section ?? "main"}:${id}:${sectionLabel ?? ""}`,
    ),
    [
      "group:monitor:overview:Monitor",
      "group:monitor:dashboards:",
      "group:monitor:explore:",
      "group:monitor:health:",
      "group:monitor:traces:",
      "group:monitor:alerts:",
      "group:insights:tasks:Insights",
      "group:insights:intents:",
      "group:insights:self-corrections:",
      "group:improve:improvements:Improve",
      "group:ship:ship:Ship",
      "settings:catalog:",
      "settings:group-apis:",
      "footer:mcp-setup:",
      "settings:agent:",
      "settings:settings:",
    ],
  );
  const row = items.find(({ id }) => id === "group-apis");
  assert.equal(row?.label, "APIs");
  assert.equal(row?.icon, "apis");
  assert.equal(row?.href, `/project/${P1}/models/embeddings`, "the row opens its first page");
  assert.equal(row?.exact, true);
  assert.deepEqual(row?.keywords, ["hosted apis"]);
  assert.deepEqual(
    row?.children?.map(({ id, href }) => `${id} ${href}`),
    [
      `project-models/embeddings /project/${P1}/models/embeddings`,
      `project-models/tool-picker /project/${P1}/models/tool-picker`,
    ],
  );
  assert.equal(shortcutHref(items, "e"), `/project/${P1}/models/embeddings`);
  assert.equal(
    activeNavItemId(`/project/${P1}/models/tool-picker`, items),
    "project-models/tool-picker",
  );
  assert.equal(
    activeNavItemId(`/project/${P1}/models/embeddings`, items),
    "project-models/embeddings",
    "the child, not the row, is lit on the shared path",
  );
  const entries = commandEntries({ items, projectId: P1, projects: [], pathname: "/" });
  assert.equal(searchCommands(entries, "hosted apis")[0]?.label, "APIs");
  assert.equal(searchCommands(entries, "routing")[0]?.label, "Tool Picker");
  assert.deepEqual(
    entries
      .filter(({ href }) => href === `/project/${P1}/models/embeddings`)
      .map(({ label }) => label),
    ["APIs"],
    "the row and its first page share a path, so ⌘K lists it once, under the row, as upstream",
  );
});

test("the Cloud edition's rail matches upstream's: the APIs row in setup, Members and Billing with jumps and keywords", () => {
  // Any ports do: only the edition's nav registrations are read.
  const cloud = createComposition("cloud", { eeComposition: createComposition("oss") });
  const project = consoleNav({ projectId: P1, additions: [], projectGroups: cloud.projectNav });
  assert.deepEqual(
    project.filter(({ section }) => section === "settings").map(({ id }) => id),
    ["catalog", "group-apis", "agent", "settings"],
  );
  assert.deepEqual(
    project.filter(({ section }) => section === "footer").map(({ id }) => id),
    ["mcp-setup"],
  );
  const row = project.find(({ id }) => id === "group-apis");
  assert.equal(row?.icon, "apis");
  assert.deepEqual(row?.keywords, ["hosted apis", "embeddings", "tool picker"]);
  assert.deepEqual(
    row?.children?.map(({ label, icon, shortcut, keywords }) => ({
      label,
      icon,
      shortcut,
      keywords,
    })),
    [
      {
        label: "Embeddings",
        icon: "embeddings",
        shortcut: "e",
        keywords: ["vectors", "usage", "api"],
      },
      {
        label: "Tool Picker",
        icon: "tool-picker",
        shortcut: "p",
        keywords: ["pick", "routing", "decision", "api"],
      },
    ],
  );
  const organization = consoleNav({
    projectId: undefined,
    organizationSlug: "acme",
    additions: [],
    organizationAdditions: cloud.organizationNav,
  });
  assert.equal(shortcutHref(organization, "m"), "/org/acme/team");
  assert.equal(shortcutHref(organization, "b"), "/org/acme/billing");
  const entries = commandEntries({ items: organization, projects: [], pathname: "/org/acme" });
  const first = (query: string) => searchCommands(entries, query)[0]?.label;
  assert.equal(first("invite"), "Members");
  assert.equal(first("people"), "Members");
  assert.equal(first("invoices"), "Billing");
  assert.equal(first("credits"), "Billing");
});

test("Settings sits in a section of its own in both rails, MCP in the footer, the edition's items in another", () => {
  const sectionsOf = (items: ReturnType<typeof consoleNav>) =>
    items.map(({ id, section }) => `${section ?? "main"}:${id}`);
  assert.deepEqual(
    sectionsOf(consoleNav({ projectId: P1, additions: [{ href: "/admin", label: "Admin" }] })),
    [
      "group:monitor:overview",
      "group:monitor:dashboards",
      "group:monitor:explore",
      "group:monitor:health",
      "group:monitor:traces",
      "group:monitor:alerts",
      "group:insights:tasks",
      "group:insights:intents",
      "group:insights:self-corrections",
      "group:improve:improvements",
      "group:ship:ship",
      "settings:catalog",
      "footer:mcp-setup",
      "settings:agent",
      "settings:settings",
      "edition:edition:/admin",
    ],
  );
  assert.deepEqual(
    sectionsOf(consoleNav({ projectId: undefined, organizationSlug: "acme", additions: [] })),
    ["main:projects", "main:integrations", "settings:org-settings"],
  );
});

test("the active item matches exact index pages and nested paths", () => {
  const items = consoleNav({ projectId: P1, additions: [{ href: "/admin", label: "Admin" }] });
  assert.equal(activeNavItemId(`/project/${P1}`, items), "overview");
  assert.equal(activeNavItemId(`/project/${P1}/settings`, items), "settings");
  assert.equal(activeNavItemId(`/project/${P1}/settings/general`, items), "settings");
  // One trace is All traces, the first page of the Traces group.
  assert.equal(activeNavItemId(`/project/${P1}/traces/abc`, items), "traces-all");
  // Agent health is lit as one item in the stage rail, and Tasks has absorbed its Tasks pages.
  assert.equal(activeNavItemId(`/project/${P1}/health`, items), "health");
  assert.equal(activeNavItemId(`/project/${P1}/health/tasks/t1`, items), "tasks");
  assert.equal(activeNavItemId(`/project/${P1}/intents/map`, items), "intents-map");
  assert.equal(activeNavItemId(`/project/${P1}/catalogs`, items), "catalog");
  assert.equal(activeNavItemId(`/project/${P1}/catalogs/tools`, items), "catalog-tools");
  assert.equal(activeNavItemId(`/project/${P1}/catalogs/skills/x`, items), "catalog-skills");
  assert.equal(activeNavItemId(`/project/${P1}/unknown`, items), null);
  assert.equal(activeNavItemId("/admin", items), "edition:/admin");
  assert.equal(activeNavItemId("/admin/users", items), "edition:/admin");
  assert.equal(activeNavItemId("/administer", items), null);
});

test("an item is lit on every path it has absorbed, old URLs included", () => {
  const items = consoleNav({ projectId: P1, additions: [] });
  const active = (path: string) => activeNavItemId(`/project/${P1}${path}`, items);
  assert.equal(active("/insights"), "overview");
  assert.equal(active("/improvement/health"), "health");
  assert.equal(active("/improvement/tool-explorer"), "tasks");
  // The longer absorbed path wins over the shorter one above it.
  assert.equal(active("/improvement/tool-explorer/suggestions"), "fixes");
  assert.equal(active("/intents/asks"), "intents-topics");
  assert.equal(active("/quality"), "quality");
  assert.equal(active("/calibration"), "quality");
  assert.equal(active("/calibration/exp-1"), "quality");
  assert.equal(active("/improvement/match-quality"), "quality");
  assert.equal(active("/runtime-events"), "settings");
  assert.equal(active("/calibrations"), null, "an absorbed path matches whole segments");
});

test("Dashboards, Explore and Alerts are Monitor items; no item lists scorers", () => {
  const items = consoleNav({ projectId: P1, additions: [] });
  assert.deepEqual(
    items
      .filter(({ section }) => section === "group:monitor")
      .map(({ label, href, sectionLabel }) => [label, href, sectionLabel]),
    [
      ["Overview", `/project/${P1}`, "Monitor"],
      ["Dashboards", `/project/${P1}/dashboards`, undefined],
      ["Explore", `/project/${P1}/explore`, undefined],
      ["Agent health", `/project/${P1}/health`, undefined],
      ["Traces", `/project/${P1}/traces`, undefined],
      ["Alerts", `/project/${P1}/alerts`, undefined],
    ],
  );
  assert.equal(items.find(({ id }) => id === "overview")?.children, undefined);
  // DESIGN.md's budget: at most 14 items in the list. The footer's MCP does not count.
  assert.ok(items.filter(({ section }) => section !== "footer").length <= 14);
  assert.equal(
    items.some(({ id }) => id === "scorers"),
    false,
  );
});

test("no two items of a project rail share an icon or a jump", () => {
  const items = consoleNav({ projectId: P1, additions: [] });
  const icons = items.map(({ icon }) => icon);
  assert.equal(new Set(icons).size, icons.length);
  const jumps = flattenNav(items).flatMap(({ shortcut }) => shortcut ?? []);
  assert.equal(new Set(jumps).size, jumps.length);
});

test("each monitoring page lights its own item, not Overview", () => {
  const items = consoleNav({ projectId: P1, additions: [] });
  assert.equal(activeNavItemId(`/project/${P1}`, items), "overview");
  assert.equal(activeNavItemId(`/project/${P1}/insights`, items), "overview");
  // A scorer is picked on Dashboards, so one scorer's page lights Dashboards.
  assert.equal(activeNavItemId(`/project/${P1}/scorers/s1`, items), "dashboards");
  assert.equal(activeNavItemId(`/project/${P1}/dashboards`, items), "dashboards");
  assert.equal(activeNavItemId(`/project/${P1}/dashboards/d1`, items), "dashboards");
  assert.equal(activeNavItemId(`/project/${P1}/explore`, items), "explore");
  assert.equal(activeNavItemId(`/project/${P1}/alerts`, items), "alerts");
  assert.deepEqual(items.find(({ id }) => id === "overview")?.also, [`/project/${P1}/insights`]);
});

test("the command menu names /dashboards Dashboards", () => {
  const entries = commandEntries({
    items: consoleNav({ projectId: P1, additions: [] }),
    projectId: P1,
    projects: [],
    pathname: `/project/${P1}`,
  });
  assert.deepEqual(
    entries
      .filter(({ href }) => href === `/project/${P1}/dashboards`)
      .map(({ group, label }) => `${group}|${label}`),
    ["Project|Dashboards"],
  );
});

test("the organization rail has no monitoring page", () => {
  const items = consoleNav({ projectId: undefined, organizationSlug: "acme", additions: [] });
  for (const id of ["dashboards", "explore", "alerts"])
    assert.equal(
      items.some((item) => item.id === id),
      false,
      id,
    );
});

test("switching project keeps the section the reader is on", () => {
  assert.equal(switchProjectHref(`/project/${P1}`, P2), `/project/${P2}`);
  assert.equal(
    switchProjectHref(`/project/${P1}/catalog/tools?q=x`, P2),
    `/project/${P2}/catalog/tools?q=x`,
  );
  assert.equal(switchProjectHref("/", P2), `/project/${P2}`);
  assert.equal(switchProjectHref("/admin", P2), `/project/${P2}`);
});

test("a project outside the organization's list is not found", () => {
  assert.equal(findProject(PROJECTS, P2)?.name, "Two");
  assert.equal(findProject(PROJECTS, "33333333-3333-4333-8333-333333333333"), undefined);
  assert.equal(findProject(PROJECTS, undefined), undefined);
  assert.equal(findProject([], P1), undefined);
});

test("the entry goes to the first project, else to onboarding, else nowhere", () => {
  assert.equal(entryHref(PROJECTS, "acme"), `/project/${P1}`);
  assert.equal(entryHref([], "acme"), ONBOARDING_ROUTE);
  assert.equal(ONBOARDING_ROUTE, "/onboarding");
  assert.equal(entryHref([], undefined), null);
});

test("the command menu lists the project's pages, the organization's, then every project", () => {
  const additions = [{ href: "/admin", label: "Admin" }];
  const entries = commandEntries({
    items: consoleNav({ projectId: P1, additions }),
    organizationItems: consoleNav({ projectId: undefined, organizationSlug: "acme", additions }),
    projectId: P1,
    projects: PROJECTS,
    pathname: `/project/${P1}/traces`,
    organizationSlug: "acme",
  });
  // A page is listed once: Summary and All intents share their group's address, and the
  // edition's Admin is on both rails.
  assert.deepEqual(
    entries.map(({ label, group, href }) => `${group}|${label}|${href}`),
    [
      `Project|Overview|/project/${P1}`,
      `Project|Dashboards|/project/${P1}/dashboards`,
      `Project|Explore|/project/${P1}/explore`,
      `Project|Agent health|/project/${P1}/health`,
      `Project|Traces|/project/${P1}/traces`,
      `Project|Agents|/project/${P1}/agents`,
      `Project|MCP servers|/project/${P1}/mcp`,
      `Project|Alerts|/project/${P1}/alerts`,
      `Project|Tasks|/project/${P1}/tasks`,
      `Project|Intents|/project/${P1}/intents`,
      `Project|Flows|/project/${P1}/intents/flows`,
      `Project|Map|/project/${P1}/intents/map`,
      `Project|Self-corrections|/project/${P1}/self-corrections`,
      `Project|Improvements|/project/${P1}/improvement`,
      `Project|Fixes|/project/${P1}/improvement/fixes`,
      `Project|Quality|/project/${P1}/quality`,
      `Project|Adaptive ranking|/project/${P1}/improvement/adaptive-ranking`,
      `Project|Ship|/project/${P1}/ship`,
      `Project|Catalog|/project/${P1}/catalogs`,
      `Project|Tools|/project/${P1}/catalogs/tools`,
      `Project|Skills|/project/${P1}/catalogs/skills`,
      `Project|Prompts|/project/${P1}/catalogs/prompts`,
      `Project|Models|/project/${P1}/catalogs/models`,
      `Project|Test a search|/project/${P1}/playground`,
      `Project|MCP|/project/${P1}/mcp-setup`,
      `Project|Agent|/project/${P1}/agent`,
      `Project|Settings|/project/${P1}/settings`,
      `Pages|Admin|/admin`,
      `Settings|API keys|/project/${P1}/settings/api-keys`,
      `Settings|Danger zone|/project/${P1}/settings/danger`,
      `Quality|Experiments|/project/${P1}/calibration`,
      `Settings|SDK events|/project/${P1}/runtime-events`,
      `Organization|Projects|/org/acme`,
      `Organization|Integrations|/org/acme/mcp`,
      `Organization|Settings|/org/acme/settings`,
      `Projects|One|/project/${P1}/traces`,
      `Projects|Two|/project/${P2}/traces`,
      `Projects|All projects|/org/acme`,
      `Projects|New project|/onboarding?organization=acme`,
    ],
  );
  assert.equal(new Set(entries.map(({ id }) => id)).size, entries.length);
});

test("outside a project the command menu lists the organization's pages only", () => {
  const entries = commandEntries({
    items: consoleNav({ projectId: undefined, organizationSlug: "acme", additions: [] }),
    projects: PROJECTS,
    pathname: "/org/acme",
    organizationSlug: "acme",
  });
  assert.deepEqual(
    entries.map(({ label, group, href }) => `${group}|${label}|${href}`),
    [
      "Organization|Projects|/org/acme",
      "Organization|Integrations|/org/acme/mcp",
      "Organization|Settings|/org/acme/settings",
      `Projects|One|/project/${P1}`,
      `Projects|Two|/project/${P2}`,
      "Projects|All projects|/org/acme",
      "Projects|New project|/onboarding?organization=acme",
    ],
  );
});

test("the command menu finds a page by its keywords, not only its name", () => {
  const entries = commandEntries({
    items: consoleNav({ projectId: P1, additions: [] }),
    organizationItems: consoleNav({
      projectId: undefined,
      organizationSlug: "acme",
      additions: [],
    }),
    projectId: P1,
    projects: PROJECTS,
    pathname: `/project/${P1}`,
    organizationSlug: "acme",
  });
  const first = (query: string) => searchCommands(entries, query)[0]?.label;
  assert.equal(first("delete project"), "Danger zone");
  assert.equal(first("api keys"), "API keys");
  assert.equal(first("experiments"), "Experiments");
  assert.equal(first("sdk events"), "SDK events");
  assert.equal(first("retries"), "Self-corrections");
  // Inside a project its own MCP page comes first; the organization's Integrations stays reachable.
  assert.equal(first("cursor"), "MCP");
  // The MCP servers page shares the words; both are found.
  assert.deepEqual(
    searchCommands(entries, "model context protocol")
      .map(({ label }) => label)
      .filter((label) => label.startsWith("MCP"))
      .sort(),
    ["MCP", "MCP servers"],
  );
  assert.deepEqual(searchCommands(entries, "zzz"), []);
});

test("an edition's nav items carry their keywords and shortcuts into the rail and ⌘K", () => {
  const organization = consoleNav({
    projectId: undefined,
    organizationSlug: "acme",
    additions: [{ href: "/admin", label: "Admin", keywords: ["operators"] }],
    organizationAdditions: [
      { path: "team", label: "Members", shortcut: "m", keywords: ["invite", "people"] },
      { path: "billing", label: "Billing" },
    ],
  });
  assert.equal(shortcutHref(organization, "m"), "/org/acme/team");
  const project = consoleNav({
    projectId: P1,
    additions: [],
    projectGroups: [
      {
        id: "apis",
        label: "APIs",
        items: [{ path: "models/embeddings", label: "Embeddings", keywords: ["vectors"] }],
      },
    ],
  });
  const entries = commandEntries({
    items: project,
    organizationItems: organization,
    projectId: P1,
    projects: [],
    pathname: `/project/${P1}`,
  });
  const first = (query: string) => searchCommands(entries, query)[0]?.label;
  assert.equal(first("invite"), "Members");
  assert.equal(first("vectors"), "Embeddings");
  assert.equal(first("operators"), "Admin");
  // An item without the new fields works as before.
  const billing = entries.find(({ label }) => label === "Billing");
  assert.deepEqual(billing, {
    id: "/org/acme/billing",
    label: "Billing",
    group: "Organization",
    href: "/org/acme/billing",
  });
});

test("g then a letter jumps to the rail item that owns it, in either rail", () => {
  const project = consoleNav({ projectId: P1, additions: [{ href: "/admin", label: "Admin" }] });
  assert.deepEqual(
    project.map(({ id, shortcut }) => `${id}:${shortcut ?? ""}`),
    [
      "overview:o",
      "dashboards:",
      "explore:",
      "health:h",
      "traces:t",
      "alerts:",
      "tasks:w",
      "intents:i",
      "self-corrections:",
      "improvements:",
      "ship:l",
      "catalog:c",
      "mcp-setup:",
      "agent:k",
      "settings:s",
      "edition:/admin:",
    ],
  );
  assert.equal(shortcutHref(project, "T"), `/project/${P1}/traces`);
  assert.equal(shortcutHref(project, "c"), `/project/${P1}/catalogs`);
  assert.equal(shortcutHref(project, "f"), `/project/${P1}/improvement/fixes`);
  assert.equal(shortcutHref(project, "x"), null);
  const organization = consoleNav({
    projectId: undefined,
    organizationSlug: "acme",
    additions: [],
  });
  assert.equal(shortcutHref(organization, "o"), "/org/acme");
  assert.equal(shortcutHref(organization, "s"), "/org/acme/settings");
});

test("visibleOrganizationNav hides only the paths given", () => {
  const nav = [
    { path: "team", label: "Members" },
    { path: "billing", label: "Billing" },
  ];
  assert.deepEqual(visibleOrganizationNav(nav, []), nav);
  assert.deepEqual(visibleOrganizationNav(nav, ["billing"]), [nav[0]]);
  assert.deepEqual(visibleOrganizationNav(nav, ["other"]), nav);
});

test("the project rail groups into Monitor, Insights, Improve and Ship, then setup, for everyone", () => {
  const items = consoleNav({
    projectId: P1,
    additions: [],
    projectGroups: [{ id: "apis", label: "APIs", items: [{ path: "models/x", label: "X" }] }],
  });
  assert.deepEqual(
    items.map(({ id, section, sectionLabel }) => `${id}|${section ?? ""}|${sectionLabel ?? ""}`),
    [
      "overview|group:monitor|Monitor",
      "dashboards|group:monitor|",
      "explore|group:monitor|",
      "health|group:monitor|",
      "traces|group:monitor|",
      "alerts|group:monitor|",
      "tasks|group:insights|Insights",
      "intents|group:insights|",
      "self-corrections|group:insights|",
      "improvements|group:improve|Improve",
      "ship|group:ship|Ship",
      "project-models/x|group:apis|APIs",
      "catalog|settings|",
      "mcp-setup|footer|",
      "agent|settings|",
      "settings|settings|",
    ],
  );
  const ship = items.find(({ id }) => id === "ship");
  assert.equal(ship?.href, `/project/${P1}/ship`, "Ship is the one new page");
  assert.equal(activeNavItemId(`/project/${P1}/ship`, items), "ship");
  assert.equal(shortcutHref(items, "l"), `/project/${P1}/ship`);
  // Tasks is a top-level page under Insights; Agent health has no sub-page.
  const tasks = items.find(({ id }) => id === "tasks");
  assert.equal(tasks?.href, `/project/${P1}/tasks`);
  assert.equal(activeNavItemId(`/project/${P1}/tasks/book-flight`, items), "tasks");
  assert.equal(shortcutHref(items, "w"), `/project/${P1}/tasks`);
  assert.equal(items.find(({ id }) => id === "health")?.children, undefined);
  assert.equal(activeNavItemId(`/project/${P1}/health`, items), "health");
  // Self-corrections is an insight and has absorbed its Agent health path.
  for (const path of ["self-corrections", "health/self-corrections"]) {
    assert.equal(activeNavItemId(`/project/${P1}/${path}`, items), "self-corrections");
  }
  // Tasks has absorbed the Agent health Tasks pages.
  assert.equal(activeNavItemId(`/project/${P1}/health/tasks`, items), "tasks");
  assert.equal(activeNavItemId(`/project/${P1}/health/tasks/sessions/s-1`, items), "tasks");
  assert.equal(activeNavItemId(`/project/${P1}/improvement/tool-explorer`, items), "tasks");
  const hrefs = commandEntries({
    items,
    projectId: P1,
    projects: PROJECTS,
    pathname: `/project/${P1}`,
  }).map((entry) => entry.href);
  assert.ok(hrefs.includes(`/project/${P1}/ship`), "⌘K reaches Ship");
});

test("the shell's organization: the project's own, else the route's, else the active one, else the first (upstream's AppFrame)", () => {
  const organizations = [
    { id: "o-acme", slug: "acme" },
    { id: "o-beta", slug: "beta" },
  ];
  const projects = [
    { id: "11111111-1111-4111-8111-111111111111", organizationId: "o-acme" },
    { id: "22222222-2222-4222-8222-222222222222", organizationId: "o-beta" },
  ];
  const pick = (pathname: string, active?: string) =>
    shellOrganization(organizations, projects, pathname, active)?.slug;
  assert.equal(pick("/project/22222222-2222-4222-8222-222222222222/traces", "acme"), "beta");
  assert.equal(pick("/org/beta/settings", "acme"), "beta");
  assert.equal(pick("/org/other", "acme"), "acme", "an unknown slug falls back to the active one");
  assert.equal(pick("/project/99999999-9999-4999-8999-999999999999", "beta"), "beta");
  assert.equal(pick("/organizations"), "acme", "with nothing else, the first");
  assert.equal(shellOrganization([], projects, "/org/acme", "acme"), undefined);
});

test("Sentiment analysis sits under Traces only with sentimentAnalysis on, and Root cause analysis is in no menu", () => {
  const root = `/project/${P1}`;
  const off = consoleNav({ projectId: P1, additions: [] });
  const flat = (items: ReturnType<typeof consoleNav>) =>
    items.flatMap((item) => [item, ...(item.children ?? [])]);
  assert.ok(
    !flat(off).some((item) => item.href.endsWith("/sentiment")),
    "off by default: no rail item",
  );
  const commandsOff = commandEntries({
    items: off,
    projectId: P1,
    projects: PROJECTS,
    pathname: root,
  });
  assert.ok(!commandsOff.some((entry) => entry.href.endsWith("/sentiment")), "and nothing in ⌘K");
  assert.deepEqual(
    off.find((item) => item.id === "traces")?.children?.map((child) => child.label),
    ["All traces", "Agents", "MCP servers"],
    "Traces holds the entity pages only",
  );

  const nav = consoleNav({ projectId: P1, additions: [], sentiment: true });
  assert.deepEqual(
    nav.find((item) => item.id === "traces")?.children?.map((child) => [child.label, child.href]),
    [
      ["All traces", `${root}/traces`],
      ["Sentiment analysis", `${root}/traces/sentiment`],
      ["Agents", `${root}/agents`],
      ["MCP servers", `${root}/mcp`],
    ],
  );
  assert.equal(activeNavItemId(`${root}/traces/sentiment`, nav), "traces-sentiment");
  // All traces is the current item on the Traces list.
  assert.equal(activeNavItemId(`${root}/traces`, nav), "traces-all");
  assert.equal(
    activeNavItemId(`${root}/traces/abc`, nav),
    "traces-all",
    "one trace is still All traces",
  );
  assert.equal(shortcutHref(nav, "t"), `${root}/traces`);
  assert.equal(nav.length, off.length, "a child, so the rail keeps its budget");
  const commands = commandEntries({
    items: nav,
    projectId: P1,
    projects: PROJECTS,
    pathname: root,
  });
  assert.ok(commands.some((entry) => entry.href === `${root}/traces/sentiment`));

  // Root cause analysis opens from task completion on Agent health alone, and lights it.
  assert.ok(!flat(nav).some((item) => item.href.includes("root-causes")));
  assert.ok(!commands.some((entry) => entry.href.includes("root-causes")));
  assert.equal(activeNavItemId(`${root}/health/root-causes`, nav), "health");
  assert.notEqual(activeNavItemId(`${root}/health/root-causes`, off), "health");
});

test("Hallucinations follows Self-corrections under Insights only with hallucinationDetection on", () => {
  const root = `/project/${P1}`;
  const commands = (items: ReturnType<typeof consoleNav>) =>
    commandEntries({ items, projectId: P1, projects: PROJECTS, pathname: root });
  const off = consoleNav({ projectId: P1, additions: [] });
  assert.ok(
    !off.some((item) => item.id === "health-hallucinations"),
    "off by default: no rail item",
  );
  assert.ok(
    !consoleNav({ projectId: P1, additions: [], sentiment: true }).some(
      (item) => item.id === "health-hallucinations",
    ),
    "its own flag, not Sentiment analysis's",
  );
  assert.ok(
    !commands(off).some((entry) => entry.href === `${root}/health/hallucinations`),
    "and nothing in ⌘K",
  );

  const nav = consoleNav({ projectId: P1, additions: [], hallucinations: true });
  const insights = nav.filter((item) => item.section === "group:insights").map((item) => item.id);
  assert.deepEqual(insights.slice(-2), ["self-corrections", "health-hallucinations"]);
  assert.equal(
    nav.find((item) => item.id === "health-hallucinations")?.href,
    `${root}/health/hallucinations`,
  );
  assert.equal(activeNavItemId(`${root}/health/hallucinations`, nav), "health-hallucinations");
  assert.equal(activeNavItemId(`${root}/health`, nav), "health");
  assert.ok(commands(nav).some((entry) => entry.href === `${root}/health/hallucinations`));
});

test("the command menu finds Self-corrections by its keywords", () => {
  const entries = commandEntries({
    items: consoleNav({ projectId: P1, additions: [] }),
    projectId: P1,
    projects: [],
    pathname: `/project/${P1}`,
  });
  for (const word of ["apologies", "retries", "gave up"]) {
    const href = `/project/${P1}/self-corrections`;
    assert.equal(searchCommands(entries, word)[0]?.href, href, word);
  }
});

test("MCP sits in the rail footer of every project rail, and Settings stays last in the list", () => {
  const cloud = createComposition("cloud", { eeComposition: createComposition("oss") });
  for (const projectGroups of [[], cloud.projectNav]) {
    const items = consoleNav({ projectId: P1, additions: [], projectGroups });
    const { list, footer } = railParts(items);
    assert.deepEqual(
      footer.map(({ id }) => id),
      ["mcp-setup"],
    );
    assert.equal(list.at(-1)?.id, "settings");
    assert.equal(list.at(-1)?.section, "settings");
  }
  const items = consoleNav({ projectId: P1, additions: [] });
  const mcp = items.find(({ id }) => id === "mcp-setup");
  assert.equal(mcp?.label, "MCP");
  assert.equal(mcp?.icon, "integrations", "the glyph of the organization's Integrations page");
  assert.equal(mcp?.href, `/project/${P1}/mcp-setup`);
  assert.equal(activeNavItemId(`/project/${P1}/mcp-setup`, items), "mcp-setup");
  assert.notEqual(
    activeNavItemId(`/project/${P1}/mcp`, items),
    "mcp-setup",
    "the MCP servers page is another page",
  );
  // The organization rail is as it was: Integrations, no project MCP item.
  assert.deepEqual(
    consoleNav({ projectId: undefined, organizationSlug: "acme", additions: [] }).map(
      ({ id }) => id,
    ),
    ["projects", "integrations", "org-settings"],
  );
});

test("Agent sits right before Settings in every project rail", () => {
  const cloud = createComposition("cloud", { eeComposition: createComposition("oss") });
  for (const projectGroups of [[], cloud.projectNav]) {
    const on = railParts(consoleNav({ projectId: P1, additions: [], projectGroups }));
    const ids = on.list.map(({ id }) => id);
    assert.deepEqual(ids.slice(-2), ["agent", "settings"]);
    assert.notEqual(ids[0], "agent", "the agent no longer heads the rail");
    const agent = on.list.at(-2);
    assert.equal(agent?.section, "settings", "it shares Settings' section, after the gap");
    assert.equal(agent?.href, `/project/${P1}/agent`);
    assert.equal(
      on.footer.some(({ id }) => id === "agent"),
      false,
    );
  }
});

test("railParts splits a rail into the scrolling list and the pinned footer, in rail order", () => {
  const project = consoleNav({ projectId: P1, additions: [{ href: "/admin", label: "Admin" }] });
  const { list, footer } = railParts(project);
  assert.deepEqual(
    footer.map(({ id }) => id),
    ["mcp-setup"],
  );
  assert.deepEqual(
    list.map(({ id }) => id),
    [
      "overview",
      "dashboards",
      "explore",
      "health",
      "traces",
      "alerts",
      "tasks",
      "intents",
      "self-corrections",
      "improvements",
      "ship",
      "catalog",
      "agent",
      "settings",
      "edition:/admin",
    ],
    "Catalog, Settings and the edition's items stay in the list",
  );
  const organization = railParts(
    consoleNav({ projectId: undefined, organizationSlug: "acme", additions: [] }),
  );
  assert.deepEqual(
    organization.list.map(({ id }) => id),
    ["projects", "integrations", "org-settings"],
  );
  assert.deepEqual(organization.footer, [], "the organization rail has no footer item");
  // The footer item keeps its active state and its ⌘K entry.
  assert.equal(activeNavItemId(`/project/${P1}/mcp-setup`, project), "mcp-setup");
  assert.ok(
    commandEntries({ items: project, projectId: P1, projects: [], pathname: "/" }).some(
      ({ href }) => href === `/project/${P1}/mcp-setup`,
    ),
  );
});

test("with evals on, Evals, Datasets and Sandboxes come before Catalog, within DESIGN.md's budget", () => {
  const items = consoleNav({
    projectId: P1,
    additions: [],
    evalsPage: true,
    sandboxPage: true,
  });
  const list = items.filter(({ section }) => section !== "footer");
  // DESIGN.md: at most 14, three more with evals.
  assert.ok(list.length <= 17, `${list.length} items`);
  const ids = list.map(({ id }) => id);
  const at = (id: string) => ids.indexOf(id);
  assert.ok(at("evals") >= 0 && at("evals") < at("datasets"));
  assert.ok(at("datasets") < at("sandboxes") && at("sandboxes") < at("catalog"));
  const datasets = items.find(({ id }) => id === "datasets");
  assert.equal(datasets?.href, `/project/${P1}/datasets`);
  const icons = list.map(({ icon }) => icon);
  assert.equal(new Set(icons).size, icons.length, "no two items share an icon");
});

test("Traces holds All traces, Agents and MCP servers; All traces is lit like any group's first page (RP-28)", () => {
  const items = consoleNav({ projectId: P1, additions: [] });
  assert.deepEqual(
    items.find(({ id }) => id === "traces")?.children?.map(({ id }) => id),
    ["traces-all", "agents", "mcp-servers"],
  );
  assert.equal(activeNavItemId(`/project/${P1}/traces`, items), "traces-all");
  assert.equal(activeNavItemId(`/project/${P1}/traces/abc`, items), "traces-all");
  assert.equal(activeNavItemId(`/project/${P1}/agents/a1`, items), "agents");
  assert.equal(activeNavItemId(`/project/${P1}/mcp/slack`, items), "mcp-servers");
  assert.equal(activeNavItemId(`/project/${P1}/traces/turns`, items), "traces-all");
  assert.deepEqual(
    items.find(({ id }) => id === "traces")?.children?.map(({ label, href }) => ({ label, href })),
    [
      { label: "All traces", href: `/project/${P1}/traces` },
      { label: "Agents", href: `/project/${P1}/agents` },
      { label: "MCP servers", href: `/project/${P1}/mcp` },
    ],
  );
});
