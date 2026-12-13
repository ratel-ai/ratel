import type {
  NavItem as EditionNavItem,
  NavIconName,
  OrganizationNavItem,
  ProjectNavGroup,
} from "@/lib/composition/ports";

export type { NavIconName };

/**
 * The console navigation (DESIGN.md, Information architecture). Pure functions of the URL and the
 * composition, so the rail, ⌘K, the `g` shortcuts and the tests read one model. Only destinations
 * this build has are listed: a page that has not landed is absent, never disabled. Items list
 * every path they absorb in `also`, so the rail lights the right item wherever the reader is, old
 * URLs included.
 */

export interface NavItem {
  /** Stable across renders and projects: core ids are fixed, edition ids derive from the href. */
  id: string;
  label: string;
  href: string;
  icon: NavIconName;
  /** The item is the current page only on this exact path (index pages). */
  exact?: boolean;
  /** Paths this item has absorbed; any of them, or anything under them, selects it. */
  also?: readonly string[];
  /** The key after `g` that jumps here. */
  shortcut?: string;
  /** Other words ⌘K finds it by. */
  keywords?: readonly string[];
  /**
   * The rail section it sits in; the rail leaves a gap between sections. Absent means `main`.
   * `footer` items leave the scrolling list: they are pinned at the rail's foot, above the account.
   */
  section?: "settings" | "footer" | "edition" | `group:${string}`;
  /** The section's heading, on its first item (an edition's project group). */
  sectionLabel?: string;
  /** Sub-pages folded under this item; its own href is the group's landing page. */
  children?: readonly NavItem[];
}

/** The rail's scrolling list and its pinned footer, each in rail order. */
export function railParts(items: readonly NavItem[]): { list: NavItem[]; footer: NavItem[] } {
  return {
    list: items.filter((item) => item.section !== "footer"),
    footer: items.filter((item) => item.section === "footer"),
  };
}

/** Every item, children included, in rail order. */
export function flattenNav(items: readonly NavItem[]): NavItem[] {
  return items.flatMap((item) => [item, ...(item.children ?? [])]);
}

const PROJECT_ROUTE = /^\/project\/([^/?#]+)/;
const ORGANIZATION_ROUTE = /^\/org\/([^/?#]+)/;

export function projectRoot(projectId: string): string {
  return `/project/${encodeURIComponent(projectId)}`;
}

export function organizationRoot(slug: string): string {
  return `/org/${encodeURIComponent(slug)}`;
}

function segment(pathname: string, route: RegExp): string | undefined {
  const match = pathname.match(route);
  if (!match) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function projectIdFromPath(pathname: string): string | undefined {
  return segment(pathname, PROJECT_ROUTE);
}

export function organizationSlugFromPath(pathname: string): string | undefined {
  return segment(pathname, ORGANIZATION_ROUTE);
}

/**
 * The rail: a project's destinations inside a project, the organization's outside one, then
 * whatever the edition adds (`composition.nav`).
 */
export function consoleNav({
  projectId,
  organizationSlug,
  additions,
  organizationAdditions = [],
  projectGroups = [],
  entityPages = false,
  sentiment = false,
  hallucinations = false,
  sandboxPage = false,
  evalsPage = false,
  agentPage = false,
  revamp = false,
}: {
  projectId: string | undefined;
  organizationSlug?: string;
  additions: readonly EditionNavItem[];
  /** Organization pages the edition adds (`composition.organizationNav`), after Projects. */
  organizationAdditions?: readonly OrganizationNavItem[];
  /**
   * Project page groups the edition adds (`composition.projectNav`): a labelled section before
   * Catalog and Settings, or a group with `row` as one collapsible row between them.
   */
  projectGroups?: readonly ProjectNavGroup[];
  /**
   * `agentsPages` on for the shown organization (RP-28): Agents and MCP servers under Traces.
   * Upstream also needs the project's data for each (`lib/agents/navigation.ts`); here both show
   * whenever the flag is on, and each page has its own empty state.
   */
  entityPages?: boolean;
  /** `sentimentAnalysis` on for the shown organization (RC-357): Sentiment analysis under Traces. */
  sentiment?: boolean;
  /** `hallucinationDetection` on for the shown organization: Hallucinations under Insights. */
  hallucinations?: boolean;
  /** `sandboxes` on for the shown organization: Sandboxes before Catalog and Settings. */
  sandboxPage?: boolean;
  /** `evals` on for the shown organization: Evals before Sandboxes. */
  evalsPage?: boolean;
  /**
   * `agents` on for the shown organization: the Agent item at the foot of the list, right before
   * Settings (ADR-0016). The agent reaches the member on the Overview first; its page is a quiet
   * destination, not the head of the rail.
   */
  agentPage?: boolean;
  /**
   * `consoleRevamp` on for the shown organization: Gian's sidebar of grouped entries and their new
   * names (`revampRailNav`). The organization rail does not change.
   */
  revamp?: boolean;
}): NavItem[] {
  const root = projectId ? projectRoot(projectId) : null;
  const projectPage = (item: ProjectNavGroup["items"][number]): NavItem => ({
    id: `project-${item.path}`,
    label: item.label,
    href: `${root}/${item.path}`,
    icon: item.icon ?? "edition",
    ...(item.shortcut ? { shortcut: item.shortcut } : {}),
    ...(item.keywords ? { keywords: item.keywords } : {}),
  });
  const organization: NavItem[] = organizationSlug
    ? [
        {
          id: "projects",
          label: "Projects",
          href: organizationRoot(organizationSlug),
          icon: "projects",
          exact: true,
          shortcut: "o",
          keywords: ["agents", "home"],
        },
        ...organizationAdditions.map(
          (item): NavItem => ({
            id: `org-${item.path}`,
            label: item.label,
            href: `${organizationRoot(organizationSlug)}/${item.path}`,
            icon: item.icon ?? "members",
            ...(item.shortcut ? { shortcut: item.shortcut } : {}),
            ...(item.keywords ? { keywords: item.keywords } : {}),
          }),
        ),
        {
          id: "integrations",
          label: "Integrations",
          href: `${organizationRoot(organizationSlug)}/mcp`,
          icon: "integrations",
          keywords: ["mcp", "connect", "claude", "cursor", "model context protocol"],
        },
        {
          id: "org-settings",
          label: "Settings",
          href: `${organizationRoot(organizationSlug)}/settings`,
          icon: "settings",
          shortcut: "s",
          section: "settings",
        },
      ]
    : [];
  const core: NavItem[] = root
    ? [
        {
          id: "overview",
          label: "Overview",
          href: root,
          icon: "overview",
          exact: true,
          also: [`${root}/insights`],
          shortcut: "o",
          keywords: ["home", "summary", "dashboard", "needs attention"],
        },
        {
          id: "health",
          label: "Agent health",
          href: `${root}/health`,
          icon: "health",
          exact: true,
          also: [`${root}/improvement/health`],
          shortcut: "h",
          keywords: ["signals", "issues", "problems", "first try", "detours"],
        },
        {
          id: "traces",
          label: "Traces",
          href: `${root}/traces`,
          icon: "traces",
          shortcut: "t",
          keywords: ["runs", "spans", "logs", "requests"],
        },
        {
          id: "catalog",
          label: "Catalog",
          href: `${root}/catalogs`,
          icon: "catalog",
          exact: true,
          shortcut: "c",
          keywords: ["tools", "skills", "descriptions", "tree", "all items"],
          children: [
            {
              id: "catalog-tools",
              label: "Tools",
              href: `${root}/catalogs/tools`,
              icon: "catalog",
              keywords: ["functions", "calls", "mcp"],
            },
            {
              id: "catalog-skills",
              label: "Skills",
              href: `${root}/catalogs/skills`,
              icon: "catalog",
              keywords: ["instructions", "prompts"],
            },
            {
              id: "catalog-prompts",
              label: "Prompts",
              href: `${root}/catalogs/prompts`,
              icon: "catalog",
              keywords: ["system prompt", "instructions", "agent config", "templates"],
            },
            {
              id: "catalog-models",
              label: "Models",
              href: `${root}/catalogs/models`,
              icon: "catalog",
              keywords: ["llm", "model settings", "temperature", "switch model", "agent config"],
            },
            {
              id: "catalog-test",
              label: "Test a search",
              href: `${root}/playground`,
              icon: "catalog",
              keywords: ["playground", "ranking", "query", "what-if"],
            },
          ],
        },
        {
          id: "intents",
          label: "Intents",
          href: `${root}/intents`,
          icon: "intents",
          exact: true,
          shortcut: "i",
          keywords: ["what people ask", "what people want", "topics", "flows", "map"],
          children: [
            {
              id: "intents-topics",
              label: "All intents",
              href: `${root}/intents`,
              icon: "intents",
              exact: true,
              also: [`${root}/intents/asks`],
              keywords: ["topics", "asks", "ask groups", "requests", "sentiment", "unanswered"],
            },
            {
              id: "intents-flows",
              label: "Flows",
              href: `${root}/intents/flows`,
              icon: "intents",
              keywords: [
                "what people ask next",
                "steps",
                "sessions",
                "conversations",
                "intent flows",
              ],
            },
            {
              id: "intents-map",
              label: "Map",
              href: `${root}/intents/map`,
              icon: "intents",
              keywords: ["intent map", "tools network", "co-usage", "tools used together", "graph"],
            },
          ],
        },
        {
          id: "improvements",
          label: "Improvements",
          href: `${root}/improvement`,
          icon: "improvements",
          exact: true,
          keywords: ["improve", "fixes", "proposals"],
          children: [
            {
              id: "fixes",
              label: "Fixes",
              href: `${root}/improvement/fixes`,
              icon: "improvements",
              also: [`${root}/improvement/tool-explorer/suggestions`],
              shortcut: "f",
              keywords: [
                "suggestions",
                "proposals",
                "rewrite",
                "retire",
                "merge",
                "tool craft",
                "what to change",
              ],
            },
            {
              id: "quality",
              label: "Quality",
              href: `${root}/quality`,
              icon: "improvements",
              also: [`${root}/quality`, `${root}/calibration`, `${root}/improvement/match-quality`],
              shortcut: "q",
              keywords: [
                "misses",
                "mismatches",
                "experiments",
                "calibration",
                "match quality",
                "descriptions",
                "rewrites",
                "searchable description",
              ],
            },
            {
              id: "adaptive-ranking",
              label: "Adaptive ranking",
              href: `${root}/improvement/adaptive-ranking`,
              icon: "improvements",
              shortcut: "a",
              keywords: ["ranking", "boost", "recall", "intent graph"],
            },
          ],
        },
        ...projectGroups
          .filter((group) => !group.row)
          .flatMap((group) =>
            group.items.map(
              (item, index): NavItem => ({
                ...projectPage(item),
                section: `group:${group.id}`,
                ...(index === 0 ? { sectionLabel: group.label } : {}),
              }),
            ),
          ),
        {
          id: "mcp-setup",
          label: "MCP",
          href: `${root}/mcp-setup`,
          icon: "integrations",
          keywords: [
            "mcp",
            "connect",
            "claude",
            "cursor",
            "model context protocol",
            "integrations",
          ],
          section: "footer",
        },
        {
          id: "settings",
          label: "Settings",
          href: `${root}/settings`,
          icon: "settings",
          also: [`${root}/runtime-events`],
          shortcut: "s",
          keywords: ["api keys", "developer", "sdk events", "danger zone"],
          section: "settings",
        },
      ]
    : organization;
  // Upstream's APIs row: one collapsible row whose landing page is its first sub-page.
  const setupRows: NavItem[] = root
    ? projectGroups.flatMap((group) => {
        const children = group.items.map(projectPage);
        if (!group.row || !children[0]) return [];
        return [
          {
            id: `group-${group.id}`,
            label: group.label,
            href: children[0].href,
            icon: group.row.icon ?? "edition",
            exact: true,
            ...(group.row.keywords ? { keywords: group.row.keywords } : {}),
            children,
          },
        ];
      })
    : [];
  const pages = {
    entityPages,
    sentiment,
    sandboxPage,
    evalsPage,
    agentPage,
    hallucinations,
  };
  return [
    ...(root && revamp
      ? revampRailNav(root, core, setupRows, pages)
      : root
        ? stageRailNav(root, core, setupRows, pages)
        : core),
    ...additions.map((item) => ({
      id: `edition:${item.href}`,
      label: item.label,
      href: item.href,
      icon: "edition" as const,
      ...(item.keywords ? { keywords: item.keywords } : {}),
      section: "edition" as const,
    })),
  ];
}

/** The page flags of the shown organization that add or remove project rail items. */
type RailPages = {
  entityPages: boolean;
  sentiment: boolean;
  sandboxPage: boolean;
  evalsPage: boolean;
  agentPage: boolean;
  hallucinations: boolean;
};

/**
 * Gian's rail (`consoleRevamp`, FCI-39): decide, investigate, set up. Overview, Fixes and Agent
 * health lead; the Investigate section holds Traces, Agents, Intents and Dashboards; Set up holds
 * Evals, Catalog and Settings; Ask Ratel and Connect sit in the footer. Routes do not change: each
 * old page is a child of one of the ten entries, and each group's first child is its landing page.
 * Search quality and Adaptive ranking join Catalog, and so do the edition's setup rows' pages.
 */
function revampRailNav(
  root: string,
  classic: readonly NavItem[],
  setupRows: readonly NavItem[],
  { entityPages, sentiment, sandboxPage, evalsPage, agentPage, hallucinations }: RailPages,
): NavItem[] {
  const pick = (id: string): NavItem => {
    const item = flattenNav(classic).find((candidate) => candidate.id === id);
    if (!item) throw new Error(`the classic rail has no ${id}`);
    return item;
  };
  const section = (id: string, label: string, items: NavItem[]): NavItem[] =>
    items.map((item, index) => ({
      ...item,
      section: `group:${id}` as const,
      ...(index === 0 ? { sectionLabel: label } : {}),
    }));
  // A group: its row opens the first child's page, and the child is the item lit there.
  const group = (item: Omit<NavItem, "exact" | "children">, children: NavItem[]): NavItem => ({
    ...item,
    exact: true,
    children,
  });
  const fixes = pick("fixes");
  const health = pick("health");
  const dashboards = dashboardsItem(root);
  const catalog = pick("catalog");
  return [
    pick("overview"),
    group(
      {
        id: "fixes",
        label: "Fixes",
        href: fixes.href,
        icon: "fixes",
        shortcut: fixes.shortcut,
        keywords: ["improvements", "improve", ...(fixes.keywords ?? [])],
      },
      [
        {
          id: "fixes-review",
          label: "To review",
          href: fixes.href,
          icon: "fixes",
          // The old Improvements index redirects to Fixes.
          also: [...(fixes.also ?? []), `${root}/improvement`],
          keywords: ["fixes", "proposals", "pending"],
        },
        { ...shipItem(root), label: "Shipped", icon: "shipped" },
      ],
    ),
    group({ ...health, also: undefined, keywords: health.keywords }, [
      {
        id: "health-issues",
        label: "Issues",
        href: health.href,
        icon: "health",
        exact: true,
        // Root cause analysis is no rail or ⌘K destination: task completion on the Summary opens it.
        also: [...(health.also ?? []), ...(sentiment ? [`${root}/health/root-causes`] : [])],
        keywords: ["agent health", "signals", "problems"],
      },
      tasksItem(root),
      selfCorrectionsItem(root),
      ...(hallucinations ? [hallucinationsItem(root)] : []),
      ...(sentiment ? [{ ...sentimentItem(root), icon: "health" as const }] : []),
    ]),
    ...section("investigate", "Investigate", [
      { ...pick("traces"), children: undefined },
      ...(entityPages
        ? [
            group(
              {
                id: "agents-group",
                label: "Agents",
                href: `${root}/agents`,
                icon: "agents",
                keywords: ["agents", "mcp servers", "multi-agent"],
              },
              entityItems(root).map((item) => ({
                ...item,
                icon: "agents" as const,
                ...(item.id === "agents" ? { id: "agents-all", label: "All agents" } : {}),
              })),
            ),
          ]
        : []),
      pick("intents"),
      group(
        {
          id: "dashboards",
          label: "Dashboards",
          href: dashboards.href,
          icon: "dashboards",
          keywords: dashboards.keywords,
        },
        [
          { ...dashboards, id: "dashboards-all", label: "All dashboards" },
          exploreItem(root),
          alertsItem(root),
        ],
      ),
    ]),
    ...classic.filter((item) => item.section?.startsWith("group:")),
    ...section("setup", "Set up", [
      ...(evalsPage
        ? [
            group(
              {
                id: "evals",
                label: "Evals",
                href: `${root}/evals`,
                icon: "evals",
                keywords: evalsItem(root).keywords,
              },
              [
                { ...evalsItem(root), id: "evals-all", label: "All evals" },
                datasetsItem(root),
                ...(sandboxPage ? [sandboxesItem(root)] : []),
              ],
            ),
          ]
        : sandboxPage
          ? [sandboxesItem(root)]
          : []),
      {
        ...catalog,
        children: [
          ...(catalog.children ?? []),
          { ...pick("quality"), label: "Search quality", icon: "catalog" },
          { ...pick("adaptive-ranking"), icon: "catalog" },
          ...setupRows.flatMap((row) => row.children ?? []),
        ],
      },
      pick("settings"),
    ]),
    ...(agentPage
      ? [
          {
            ...agentItem(root),
            label: "Ask Ratel",
            icon: "ask" as const,
            section: "footer" as const,
          },
        ]
      : []),
    { ...pick("mcp-setup"), label: "Connect" },
  ];
}

/**
 * Group the project rail by stage (upstream's `stageRailNav`, in this flat model: a stage is a
 * labelled section). Monitor contains Agent health, without sub-pages, and also has Dashboards,
 * Explore and Alerts. Insights contains Tasks (`/tasks`) and Self-corrections
 * (`/self-corrections`), top-level pages that absorb their Agent health paths. Ship is new.
 * Catalog, the edition's setup rows, Agent (with the `agents` flag) and Settings close the list,
 * unlabelled; MCP sits in the footer. With `hallucinationDetection`, Hallucinations follows
 * Self-corrections under Insights.
 */
function stageRailNav(
  root: string,
  classic: readonly NavItem[],
  setupRows: readonly NavItem[],
  { entityPages, sentiment, sandboxPage, evalsPage, agentPage, hallucinations }: RailPages,
): NavItem[] {
  const pick = (id: string): NavItem => {
    const item = classic.find((candidate) => candidate.id === id);
    if (!item) throw new Error(`the classic rail has no ${id}`);
    return item;
  };
  const stage = (id: string, label: string, items: NavItem[]): NavItem[] =>
    items.map((item, index) => ({
      ...item,
      section: `group:${id}` as const,
      ...(index === 0 ? { sectionLabel: label } : {}),
    }));
  const classicHealth = pick("health");
  // Root cause analysis is no rail or ⌘K destination: task completion on the Summary opens it.
  const health: NavItem = sentiment
    ? { ...classicHealth, also: [...(classicHealth.also ?? []), `${root}/health/root-causes`] }
    : classicHealth;
  const selfCorrections = selfCorrectionsItem(root);
  const tasks = tasksItem(root);
  const ship = shipItem(root);
  // Upstream's entities (RC-775, RC-777) fold under Traces, so the rail keeps its budget.
  const classicTraces = pick("traces");
  const traces: NavItem =
    entityPages || sentiment
      ? {
          ...classicTraces,
          children: [
            {
              id: "traces-all",
              label: "All traces",
              href: classicTraces.href,
              icon: "traces",
            },
            ...(sentiment ? [sentimentItem(root)] : []),
            ...(entityPages ? entityItems(root) : []),
          ],
        }
      : classicTraces;
  const overview = pick("overview");
  const agent: NavItem = { ...agentItem(root), section: "settings" };
  return [
    ...stage("monitor", "Monitor", withMonitoringPages(root, { overview, health, traces })),
    ...stage("insights", "Insights", [
      tasks,
      pick("intents"),
      selfCorrections,
      ...(hallucinations ? [hallucinationsItem(root)] : []),
    ]),
    ...stage("improve", "Improve", [pick("improvements")]),
    ...stage("ship", "Ship", [ship]),
    ...classic.filter((item) => item.section?.startsWith("group:")),
    ...(evalsPage
      ? [evalsItem(root), datasetsItem(root)].map((item) => ({
          ...item,
          section: "settings" as const,
        }))
      : []),
    ...(sandboxPage ? [{ ...sandboxesItem(root), section: "settings" as const }] : []),
    { ...pick("catalog"), section: "settings" },
    ...setupRows.map((item) => ({ ...item, section: "settings" as const })),
    pick("mcp-setup"),
    ...(agentPage ? [agent] : []),
    pick("settings"),
  ];
}

/** Self-corrections: a top-level page that absorbs its old Agent health path. */
function selfCorrectionsItem(root: string): NavItem {
  return {
    id: "self-corrections",
    label: "Self-corrections",
    href: `${root}/self-corrections`,
    icon: "self-corrections",
    also: [`${root}/health/self-corrections`],
    keywords: ["retries", "apologies", "sorry", "tried again", "gave up", "backtracks"],
  };
}

/** Tasks: a top-level page that absorbs its old Agent health and tool explorer paths. */
function tasksItem(root: string): NavItem {
  return {
    id: "tasks",
    label: "Tasks",
    href: `${root}/tasks`,
    icon: "tasks",
    shortcut: "w",
    also: [`${root}/health/tasks`, `${root}/improvement/tool-explorer`],
    keywords: ["tasks", "workflows", "scores", "issues", "tool craft"],
  };
}

/** Ship: what went live. */
function shipItem(root: string): NavItem {
  return {
    id: "ship",
    label: "Ship",
    href: `${root}/ship`,
    icon: "ship",
    shortcut: "l",
    keywords: ["shipped", "live", "released", "deployed", "applied", "shipments"],
  };
}

/** The project agent (`agents`, ADR-0016). */
function agentItem(root: string): NavItem {
  return {
    id: "agent",
    label: "Agent",
    href: `${root}/agent`,
    icon: "agent",
    shortcut: "k",
    keywords: ["project agent", "ask", "chat", "assistant", "threads"],
  };
}

/** Evals (`evals`). */
function evalsItem(root: string): NavItem {
  return {
    id: "evals",
    label: "Evals",
    href: `${root}/evals`,
    icon: "evals",
    keywords: ["evals", "runs", "scores", "baseline", "trials", "matrix"],
  };
}

/** Datasets (`evals`). */
function datasetsItem(root: string): NavItem {
  return {
    id: "datasets",
    label: "Datasets",
    href: `${root}/datasets`,
    icon: "datasets",
    keywords: ["datasets", "cases", "rows", "eval cases", "rql"],
  };
}

/** Sandboxes (`sandboxes`). */
function sandboxesItem(root: string): NavItem {
  return {
    id: "sandboxes",
    label: "Sandboxes",
    href: `${root}/sandboxes`,
    icon: "apis",
    keywords: ["sandbox", "push", "versions", "secrets", "playground", "run"],
  };
}

/** Hallucinations (`hallucinationDetection`): what the agent made up, an Insights page. */
function hallucinationsItem(root: string): NavItem {
  return {
    id: "health-hallucinations",
    label: "Hallucinations",
    href: `${root}/health/hallucinations`,
    icon: "hallucinations",
    keywords: [
      "hallucination",
      "made up",
      "wrong tool",
      "tool that doesn't exist",
      "not found",
      "false done",
      "claimed done",
    ],
  };
}

/** Sentiment analysis (`sentimentAnalysis`, RC-357), a child of Traces. */
function sentimentItem(root: string): NavItem {
  return {
    id: "traces-sentiment",
    label: "Sentiment analysis",
    href: `${root}/traces/sentiment`,
    icon: "traces",
    keywords: ["satisfaction", "sentiment", "satisfied", "unsatisfied", "how people took it"],
  };
}

/** Agents and MCP servers, children of Traces. */
function entityItems(root: string): NavItem[] {
  return [
    {
      id: "agents",
      label: "Agents",
      href: `${root}/agents`,
      icon: "traces",
      keywords: ["agents", "multi-agent", "sub-agents", "handoffs", "cost", "errors"],
    },
    {
      id: "mcp-servers",
      label: "MCP servers",
      href: `${root}/mcp`,
      icon: "traces",
      keywords: ["mcp", "model context protocol", "servers", "tools", "latency", "errors"],
    },
  ];
}

/**
 * Monitor with Dashboards, Explore and Alerts, each an item of its own: they are destinations as much
 * as the pages beside them.
 */
function withMonitoringPages(
  root: string,
  { overview, health, traces }: { overview: NavItem; health: NavItem; traces: NavItem },
): NavItem[] {
  return [overview, dashboardsItem(root), exploreItem(root), health, traces, alertsItem(root)];
}

function dashboardsItem(root: string): NavItem {
  return {
    id: "dashboards",
    label: "Dashboards",
    href: `${root}/dashboards`,
    icon: "dashboards",
    // A scorer has no list page: it is picked where it is used. One scorer's page lights Dashboards.
    also: [`${root}/scorers`],
    keywords: ["dashboards", "widgets", "charts", "metrics", "scorers", "scores", "judge"],
  };
}

function exploreItem(root: string): NavItem {
  return {
    id: "explore",
    label: "Explore",
    href: `${root}/explore`,
    icon: "explore",
    keywords: ["query", "analyze", "playground", "charts", "funnel", "flow"],
  };
}

function alertsItem(root: string): NavItem {
  return {
    id: "alerts",
    label: "Alerts",
    href: `${root}/alerts`,
    icon: "alerts",
    keywords: ["threshold", "notifications", "slack", "monitors"],
  };
}

export type CommandEntry = {
  id: string;
  label: string;
  group: string;
  href: string;
  keywords?: readonly string[];
};

/**
 * Everything ⌘K reaches: every rail item, the pages that live one level down, from inside a
 * project its organization's pages too, then every project at the section being read. A page is
 * listed once, under the first item that leads to it.
 */
export function commandEntries({
  items,
  organizationItems = [],
  projectId,
  projects,
  pathname,
  organizationSlug,
}: {
  /** The rail being shown. */
  items: readonly NavItem[];
  /** The organization's rail, when `items` is a project's. */
  organizationItems?: readonly NavItem[];
  /** The project `items` belongs to; absent on the organization rail. */
  projectId?: string;
  projects: readonly { id: string; name: string }[];
  pathname: string;
  organizationSlug?: string;
}): CommandEntry[] {
  const pages: CommandEntry[] = [];
  const add = (group: string, rail: readonly NavItem[]) => {
    for (const { label, href, keywords, section } of flattenNav(rail)) {
      pages.push({
        id: href,
        label,
        // An edition's own destinations (`composition.nav`) belong to neither scope.
        group: section === "edition" ? "Pages" : group,
        href,
        ...(keywords ? { keywords } : {}),
      });
    }
  };
  if (projectId) {
    const root = projectRoot(projectId);
    const below = (path: string, label: string, group: string, keywords: string[]) =>
      pages.push({ id: `${root}/${path}`, label, group, href: `${root}/${path}`, keywords });
    add("Project", items);
    below("settings/api-keys", "API keys", "Settings", ["sdk", "token", "credentials", "connect"]);
    below("settings/danger", "Danger zone", "Settings", ["delete project"]);
    // Under Quality's name in the rail shown: Search quality with `consoleRevamp`.
    const quality =
      flattenNav(items).find((item) => item.href === `${root}/quality`)?.label ?? "Quality";
    below("calibration", "Experiments", quality, ["calibration", "comparison", "shadow"]);
    below("runtime-events", "SDK events", "Settings", [
      "runtime events",
      "dropped",
      "rejected",
      "developer",
    ]);
    add("Organization", organizationItems);
  } else {
    add("Organization", items);
  }
  const seen = new Set<string>();
  return [
    ...pages.filter((entry) => {
      if (seen.has(entry.href)) return false;
      seen.add(entry.href);
      return true;
    }),
    ...projects.map(({ id, name }) => ({
      id: `project:${id}`,
      label: name,
      group: "Projects",
      href: switchProjectHref(pathname, id),
    })),
    ...(organizationSlug
      ? [
          {
            id: "org:projects",
            label: "All projects",
            group: "Projects",
            href: organizationRoot(organizationSlug),
          },
          {
            id: "org:new-project",
            label: "New project",
            group: "Projects",
            href: newProjectHref(organizationSlug),
          },
        ]
      : []),
  ];
}

function matches(pathname: string, path: string): boolean {
  return pathname === path || pathname.startsWith(`${path}/`);
}

/** Where `g` then `key` goes, or null when no rail item owns the key. */
export function shortcutHref(items: readonly NavItem[], key: string): string | null {
  return flattenNav(items).find((item) => item.shortcut === key.toLowerCase())?.href ?? null;
}

/**
 * The item for the current page: the one whose own path or absorbed path matches most
 * specifically, children included, so `/catalogs/tools` selects Tools rather than the Catalog
 * group above it.
 */
export function activeNavItemId(pathname: string, items: readonly NavItem[]): string | null {
  let best: { id: string; length: number } | null = null;
  for (const item of flattenNav(items)) {
    const candidates: string[] = [];
    if (item.exact ? pathname === item.href : matches(pathname, item.href)) {
      candidates.push(item.href);
    }
    for (const path of item.also ?? []) if (matches(pathname, path)) candidates.push(path);
    // On a tie the later item wins: a group's first child shares the group's path (Intents and
    // All intents), and the child is the page the reader is on.
    for (const path of candidates) {
      if (!best || path.length >= best.length) {
        best = { id: item.id, length: path.length };
      }
    }
  }
  return best?.id ?? null;
}

/** The same section in another project; outside a project, that project's root. */
export function switchProjectHref(path: string, projectId: string): string {
  return PROJECT_ROUTE.test(path)
    ? path.replace(PROJECT_ROUTE, projectRoot(projectId))
    : projectRoot(projectId);
}

/** A project of the organization's list, or nothing: a route never trusts the id in its URL. */
export function findProject<T extends { id: string }>(
  projects: readonly T[],
  id: string | undefined,
): T | undefined {
  return id ? projects.find((project) => project.id === id) : undefined;
}

/** The project-creation flow, outside the console shell: the first project and every later one. */
export const ONBOARDING_ROUTE = "/onboarding";

/** "New project": onboarding for the organization, which creates the project and its API key. */
export function newProjectHref(organizationSlug: string): string {
  return `${ONBOARDING_ROUTE}?organization=${encodeURIComponent(organizationSlug)}`;
}

/**
 * Where the console opens: the first project, else onboarding, so a fresh install sets up its
 * first project before it meets an empty projects page. Null without an organization.
 */
export function entryHref(
  projects: readonly { id: string }[],
  organizationSlug: string | undefined,
): string | null {
  if (projects[0]) return projectRoot(projects[0].id);
  return organizationSlug ? ONBOARDING_ROUTE : null;
}

/**
 * The organization the shell shows (upstream's `AppFrame`): the open project's own, else the one
 * the route names, else the active one, else the first. The reader may be in a project or an
 * organization page of any organization they belong to; the active one is only the fallback.
 */
export function shellOrganization<O extends { id: string; slug: string }>(
  organizations: readonly O[],
  projects: readonly { id: string; organizationId: string }[],
  pathname: string,
  activeSlug?: string | null,
): O | undefined {
  const project = findProject(projects, projectIdFromPath(pathname));
  const routeSlug = organizationSlugFromPath(pathname);
  return (
    organizations.find(({ id }) => id === project?.organizationId) ??
    organizations.find(({ slug }) => slug === routeSlug) ??
    organizations.find(({ slug }) => slug === activeSlug) ??
    organizations[0]
  );
}

/** The edition's organization pages without the paths it hides for this organization. */
export function visibleOrganizationNav(
  nav: readonly OrganizationNavItem[],
  hidden: readonly string[],
): OrganizationNavItem[] {
  return nav.filter((item) => !hidden.includes(item.path));
}
