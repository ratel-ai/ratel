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
      { id: "fixes", href: `/project/${P1}/improvement/fixes` },
      { id: "health", href: `/project/${P1}/health` },
      { id: "traces", href: `/project/${P1}/traces` },
      { id: "agents-group", href: `/project/${P1}/agents` },
      { id: "intents", href: `/project/${P1}/intents` },
      { id: "dashboards", href: `/project/${P1}/dashboards` },
      { id: "catalog", href: `/project/${P1}/catalogs` },
      { id: "settings", href: `/project/${P1}/settings` },
      { id: "agent", href: `/project/${P1}/agent` },
      { id: "mcp-setup", href: `/project/${P1}/mcp-setup` },
    ],
  );
  const children = (id: string) =>
    items.find((item) => item.id === id)?.children?.map(({ id, href }) => ({ id, href }));
  assert.deepEqual(children("fixes"), [
    { id: "fixes-review", href: `/project/${P1}/improvement/fixes` },
    { id: "ship", href: `/project/${P1}/ship` },
  ]);
  assert.deepEqual(children("health"), [
    { id: "health-issues", href: `/project/${P1}/health` },
    { id: "tasks", href: `/project/${P1}/tasks` },
    { id: "self-corrections", href: `/project/${P1}/self-corrections` },
  ]);
  assert.deepEqual(children("intents"), [
    { id: "intents-topics", href: `/project/${P1}/intents` },
    { id: "intents-flows", href: `/project/${P1}/intents/flows` },
    { id: "intents-map", href: `/project/${P1}/intents/map` },
  ]);
  assert.deepEqual(children("dashboards"), [
    { id: "dashboards-all", href: `/project/${P1}/dashboards` },
    { id: "explore", href: `/project/${P1}/explore` },
    { id: "alerts", href: `/project/${P1}/alerts` },
  ]);
  assert.deepEqual(children("catalog"), [
    { id: "catalog-tools", href: `/project/${P1}/catalogs/tools` },
    { id: "catalog-skills", href: `/project/${P1}/catalogs/skills` },
    { id: "catalog-prompts", href: `/project/${P1}/catalogs/prompts` },
    { id: "catalog-models", href: `/project/${P1}/catalogs/models` },
    { id: "catalog-test", href: `/project/${P1}/playground` },
    { id: "quality", href: `/project/${P1}/quality` },
    { id: "adaptive-ranking", href: `/project/${P1}/improvement/adaptive-ranking` },
  ]);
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
    consoleNav({ projectId: P1, organizationSlug: "acme", additions: [] }),
    consoleNav({ projectId: P1, additions: [] }),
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
  assert.equal(withProject.length, 12);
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
      "fixes",
      "health",
      "traces",
      "agents-group",
      "intents",
      "dashboards",
      "catalog",
      "settings",
      "agent",
      "mcp-setup",
    ],
  );
  assert.deepEqual(
    items.flatMap(({ sectionLabel }) => (sectionLabel ? [sectionLabel] : [])),
    ["Investigate", "Set up"],
  );
});

test("an edition's project group sits between Investigate and Set up, under its label", () => {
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
      "main:overview:",
      "main:fixes:",
      "main:health:",
      "group:investigate:traces:Investigate",
      "group:investigate:agents-group:",
      "group:investigate:intents:",
      "group:investigate:dashboards:",
      "group:apis:project-models/embeddings:APIs",
      "group:apis:project-models/tool-picker:",
      "group:setup:catalog:Set up",
      "group:setup:settings:",
      "footer:agent:",
      "footer:mcp-setup:",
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

test("the Cloud edition's rail: the APIs pages under Catalog, Members and Billing with jumps and keywords", () => {
  // Any ports do: only the edition's nav registrations are read.
  const cloud = createComposition("cloud", { eeComposition: createComposition("oss") });
  const project = consoleNav({ projectId: P1, additions: [], projectGroups: cloud.projectNav });
  assert.deepEqual(
    project.filter(({ section }) => section === "footer").map(({ id }) => id),
    ["agent", "mcp-setup"],
  );
  assert.equal(
    project.some(({ id }) => id === "group-apis"),
    false,
    "the setup row's pages join Catalog; the row is not in the rail",
  );
  const catalog = project.find(({ id }) => id === "catalog");
  assert.deepEqual(
    catalog?.children?.slice(-2).map(({ label, icon, shortcut, keywords }) => ({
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
  const projectEntries = commandEntries({
    items: project,
    projectId: P1,
    projects: [],
    pathname: "/",
  });
  assert.equal(searchCommands(projectEntries, "routing")[0]?.label, "Tool Picker");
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

test("Settings closes Set up, Connect sits in the footer, the edition's items in a section of their own", () => {
  const sectionsOf = (items: ReturnType<typeof consoleNav>) =>
    items.map(({ id, section }) => `${section ?? "main"}:${id}`);
  assert.deepEqual(
    sectionsOf(consoleNav({ projectId: P1, additions: [{ href: "/admin", label: "Admin" }] })),
    [
      "main:overview",
      "main:fixes",
      "main:health",
      "group:investigate:traces",
      "group:investigate:agents-group",
      "group:investigate:intents",
      "group:investigate:dashboards",
      "group:setup:catalog",
      "group:setup:settings",
      "footer:agent",
      "footer:mcp-setup",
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
  assert.equal(activeNavItemId(`/project/${P1}/traces/abc`, items), "traces");
  // Agent health lights its first child, and Tasks has absorbed its Tasks pages.
  assert.equal(activeNavItemId(`/project/${P1}/health`, items), "health-issues");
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
  assert.equal(active("/improvement/health"), "health-issues");
  assert.equal(active("/improvement/tool-explorer"), "tasks");
  // The longer absorbed path wins over the shorter one above it.
  assert.equal(active("/improvement/tool-explorer/suggestions"), "fixes-review");
  assert.equal(active("/intents/asks"), "intents-topics");
  assert.equal(active("/quality"), "quality");
  assert.equal(active("/calibration"), "quality");
  assert.equal(active("/calibration/exp-1"), "quality");
  assert.equal(active("/improvement/match-quality"), "quality");
  assert.equal(active("/runtime-events"), "settings");
  assert.equal(active("/calibrations"), null, "an absorbed path matches whole segments");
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
  assert.equal(activeNavItemId(`/project/${P1}/scorers/s1`, items), "dashboards-all");
  assert.equal(activeNavItemId(`/project/${P1}/dashboards`, items), "dashboards-all");
  assert.equal(activeNavItemId(`/project/${P1}/dashboards/d1`, items), "dashboards-all");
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
  // A page is listed once: a group and its first child share an address, and the
  // edition's Admin is on both rails.
  assert.deepEqual(
    entries.map(({ label, group, href }) => `${group}|${label}|${href}`),
    [
      `Project|Overview|/project/${P1}`,
      `Project|Fixes|/project/${P1}/improvement/fixes`,
      `Project|Shipped|/project/${P1}/ship`,
      `Project|Agent health|/project/${P1}/health`,
      `Project|Tasks|/project/${P1}/tasks`,
      `Project|Self-corrections|/project/${P1}/self-corrections`,
      `Project|Traces|/project/${P1}/traces`,
      `Project|Agents|/project/${P1}/agents`,
      `Project|MCP servers|/project/${P1}/mcp`,
      `Project|Intents|/project/${P1}/intents`,
      `Project|Flows|/project/${P1}/intents/flows`,
      `Project|Map|/project/${P1}/intents/map`,
      `Project|Dashboards|/project/${P1}/dashboards`,
      `Project|Explore|/project/${P1}/explore`,
      `Project|Alerts|/project/${P1}/alerts`,
      `Project|Catalog|/project/${P1}/catalogs`,
      `Project|Tools|/project/${P1}/catalogs/tools`,
      `Project|Skills|/project/${P1}/catalogs/skills`,
      `Project|Prompts|/project/${P1}/catalogs/prompts`,
      `Project|Models|/project/${P1}/catalogs/models`,
      `Project|Test a search|/project/${P1}/playground`,
      `Project|Search quality|/project/${P1}/quality`,
      `Project|Adaptive ranking|/project/${P1}/improvement/adaptive-ranking`,
      `Project|Settings|/project/${P1}/settings`,
      `Project|Ask Ratel|/project/${P1}/agent`,
      `Project|Connect|/project/${P1}/mcp-setup`,
      `Pages|Admin|/admin`,
      `Settings|API keys|/project/${P1}/settings/api-keys`,
      `Settings|Danger zone|/project/${P1}/settings/danger`,
      `Search quality|Experiments|/project/${P1}/calibration`,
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
  // Inside a project its own Connect page comes first; the organization's Integrations stays reachable.
  assert.equal(first("cursor"), "Connect");
  // The MCP servers page shares the words; both are found.
  assert.deepEqual(
    searchCommands(entries, "model context protocol")
      .map(({ label }) => label)
      .filter((label) => label === "Connect" || label === "MCP servers")
      .sort(),
    ["Connect", "MCP servers"],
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
      "fixes:f",
      "health:h",
      "traces:t",
      "agents-group:",
      "intents:i",
      "dashboards:",
      "catalog:c",
      "settings:s",
      "agent:k",
      "mcp-setup:",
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

test("Sentiment analysis sits under Agent health only with sentimentAnalysis on, and Root cause analysis is in no menu", () => {
  const root = `/project/${P1}`;
  const off = consoleNav({ projectId: P1, additions: [] });
  assert.ok(
    !flattenNav(off).some((item) => item.href.endsWith("/sentiment")),
    "off by default: no rail item",
  );
  const commandsOff = commandEntries({
    items: off,
    projectId: P1,
    projects: PROJECTS,
    pathname: root,
  });
  assert.ok(!commandsOff.some((entry) => entry.href.endsWith("/sentiment")), "and nothing in ⌘K");

  const nav = consoleNav({ projectId: P1, additions: [], sentiment: true });
  assert.deepEqual(
    nav.find((item) => item.id === "health")?.children?.at(-1)?.label,
    "Sentiment analysis",
  );
  assert.equal(activeNavItemId(`${root}/traces/sentiment`, nav), "traces-sentiment");
  assert.equal(activeNavItemId(`${root}/traces`, nav), "traces", "Traces stays one row");
  assert.equal(nav.length, off.length, "a child, so the rail keeps its budget");
  const commands = commandEntries({
    items: nav,
    projectId: P1,
    projects: PROJECTS,
    pathname: root,
  });
  assert.ok(commands.some((entry) => entry.href === `${root}/traces/sentiment`));

  // Root cause analysis opens from task completion on Agent health alone, and lights it.
  assert.ok(!flattenNav(nav).some((item) => item.href.includes("root-causes")));
  assert.ok(!commands.some((entry) => entry.href.includes("root-causes")));
  assert.equal(activeNavItemId(`${root}/health/root-causes`, nav), "health-issues");
  assert.notEqual(activeNavItemId(`${root}/health/root-causes`, off), "health-issues");
});

test("Hallucinations follows Self-corrections under Agent health only with hallucinationDetection on", () => {
  const root = `/project/${P1}`;
  const commands = (items: ReturnType<typeof consoleNav>) =>
    commandEntries({ items, projectId: P1, projects: PROJECTS, pathname: root });
  const off = consoleNav({ projectId: P1, additions: [] });
  assert.ok(
    !flattenNav(off).some((item) => item.id === "health-hallucinations"),
    "off by default: no rail item",
  );
  assert.ok(
    !flattenNav(consoleNav({ projectId: P1, additions: [], sentiment: true })).some(
      (item) => item.id === "health-hallucinations",
    ),
    "its own flag, not Sentiment analysis's",
  );
  assert.ok(
    !commands(off).some((entry) => entry.href === `${root}/health/hallucinations`),
    "and nothing in ⌘K",
  );

  const nav = consoleNav({ projectId: P1, additions: [], hallucinations: true });
  const health = nav.find((item) => item.id === "health")?.children?.map((item) => item.id);
  assert.deepEqual(health?.slice(-2), ["self-corrections", "health-hallucinations"]);
  assert.equal(activeNavItemId(`${root}/health/hallucinations`, nav), "health-hallucinations");
  assert.equal(activeNavItemId(`${root}/health`, nav), "health-issues");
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

test("Connect sits in the rail footer of every project rail, and Settings stays last in the list", () => {
  const cloud = createComposition("cloud", { eeComposition: createComposition("oss") });
  for (const projectGroups of [[], cloud.projectNav]) {
    const items = consoleNav({ projectId: P1, additions: [], projectGroups });
    const { list, footer } = railParts(items);
    assert.deepEqual(
      footer.map(({ id }) => id),
      ["agent", "mcp-setup"],
    );
    assert.equal(list.at(-1)?.id, "settings");
  }
  const items = consoleNav({ projectId: P1, additions: [] });
  const connect = items.find(({ id }) => id === "mcp-setup");
  assert.equal(connect?.label, "Connect");
  assert.equal(connect?.icon, "integrations", "the glyph of the organization's Integrations page");
  assert.equal(connect?.href, `/project/${P1}/mcp-setup`);
  assert.equal(activeNavItemId(`/project/${P1}/mcp-setup`, items), "mcp-setup");
  assert.notEqual(
    activeNavItemId(`/project/${P1}/mcp`, items),
    "mcp-setup",
    "the MCP servers page is another page",
  );
  // The organization rail is as it was: Integrations, no project Connect item.
  assert.deepEqual(
    consoleNav({ projectId: undefined, organizationSlug: "acme", additions: [] }).map(
      ({ id }) => id,
    ),
    ["projects", "integrations", "org-settings"],
  );
});

test("Ask Ratel sits in the footer before Connect in every project rail", () => {
  const cloud = createComposition("cloud", { eeComposition: createComposition("oss") });
  for (const projectGroups of [[], cloud.projectNav]) {
    const on = railParts(consoleNav({ projectId: P1, additions: [], projectGroups }));
    assert.deepEqual(
      on.footer.map(({ id }) => id),
      ["agent", "mcp-setup"],
    );
    assert.equal(on.footer[0]?.href, `/project/${P1}/agent`);
    assert.equal(
      on.list.some(({ id }) => id === "agent"),
      false,
    );
  }
});

test("railParts splits a rail into the scrolling list and the pinned footer, in rail order", () => {
  const project = consoleNav({ projectId: P1, additions: [{ href: "/admin", label: "Admin" }] });
  const { list, footer } = railParts(project);
  assert.deepEqual(
    footer.map(({ id }) => id),
    ["agent", "mcp-setup"],
  );
  assert.deepEqual(
    list.map(({ id }) => id),
    [
      "overview",
      "fixes",
      "health",
      "traces",
      "agents-group",
      "intents",
      "dashboards",
      "catalog",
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
