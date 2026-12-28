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
  /** A jump into a tab that does not have a separate rail item; `label` names the tab. */
  tabShortcut?: { key: string; href: string; label: string };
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
  sentiment = false,
  hallucinations = false,
  agentFeedback = false,
  sandboxPage = false,
  evalsPage = false,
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
  /** `sentimentAnalysis` on for the shown organization (RC-357): Sentiment under Insights. */
  sentiment?: boolean;
  /** `hallucinationDetection` on for the shown organization: Hallucinations under Insights. */
  hallucinations?: boolean;
  /** `agentFeedback` on for the shown organization: Agent feedback under Insights. */
  agentFeedback?: boolean;
  /** `sandboxes` on for the shown organization: Sandboxes before Catalog and Settings. */
  sandboxPage?: boolean;
  /** `evals` on for the shown organization: Evals before Sandboxes. */
  evalsPage?: boolean;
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

          shortcut: "o",
          keywords: ["home", "summary", "dashboard", "needs attention"],
        },
        {
          id: "health",
          label: "Agent Health",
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
          label: "Context",
          href: `${root}/catalogs`,
          icon: "catalog",
          exact: true,
          shortcut: "c",
          keywords: ["tools", "skills", "descriptions", "tree", "all items"],
          children: [
            {
              id: "catalog-prompts",
              label: "Prompts",
              href: `${root}/catalogs/prompts`,
              icon: "catalog",
              keywords: ["system prompt", "instructions", "agent config", "templates"],
            },
            {
              id: "catalog-tools",
              tabShortcut: {
                key: "a",
                href: `${root}/improvement/adaptive-ranking`,
                label: "Adaptive Ranking",
              },
              label: "Tools & Skills",
              icon: "catalog",
              href: `${root}/catalogs/tools`,
              also: [`${root}/catalogs/skills`, `${root}/improvement/adaptive-ranking`],
              keywords: ["functions", "calls", "skills", "adaptive ranking", "boost", "recall"],
            },
            {
              id: "catalog-models",
              label: "Models",
              href: `${root}/catalogs/models`,
              icon: "catalog",
              keywords: ["llm", "model settings", "temperature", "switch model", "agent config"],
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
          id: "fixes",
          label: "Need you",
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
  return [
    ...(root
      ? stageRailNav(root, core, setupRows, {
          sentiment,
          sandboxPage,
          evalsPage,
          hallucinations,
          agentFeedback,
        })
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

function stageRailNav(
  root: string,
  classic: readonly NavItem[],
  setupRows: readonly NavItem[],
  {
    sentiment,
    sandboxPage,
    evalsPage,
    hallucinations,
    agentFeedback,
  }: {
    sentiment: boolean;
    sandboxPage: boolean;
    evalsPage: boolean;
    hallucinations: boolean;
    agentFeedback: boolean;
  },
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
  const selfCorrections: NavItem = {
    id: "self-corrections",
    label: "Self-corrections",
    href: `${root}/self-corrections`,
    icon: "self-corrections",
    also: [`${root}/health/self-corrections`],
    keywords: ["retries", "apologies", "sorry", "tried again", "gave up", "backtracks"],
  };
  const tasks: NavItem = {
    id: "tasks",
    label: "Tasks",
    href: `${root}/tasks`,
    icon: "tasks",
    shortcut: "w",
    also: [`${root}/health/tasks`, `${root}/improvement/tool-explorer`],
    keywords: ["tasks", "scores", "issues", "tool craft"],
  };
  const ship: NavItem = {
    id: "ship",
    label: "Shipped",
    href: `${root}/ship`,
    icon: "ship",
    shortcut: "l",
    keywords: ["shipped", "live", "released", "deployed", "applied", "shipments"],
  };
  const group = (id: string, label: string, icon: NavIconName, children: NavItem[]): NavItem => ({
    id,
    label,
    icon,
    href: children[0].href,
    exact: true,
    keywords: [children[0].label, ...(children[0].keywords ?? [])],
    children,
  });
  const evals: NavItem[] = [];
  if (evalsPage)
    evals.push({
      id: "suites",
      label: "Suites",
      href: `${root}/evals`,
      icon: "evals",
      keywords: ["runs", "scores", "baseline", "trials", "matrix"],
    });
  if (sandboxPage)
    evals.push({
      id: "sandboxes",
      label: "Sandboxes",
      href: `${root}/sandboxes`,
      icon: "apis",
      keywords: ["sandbox", "push", "versions", "secrets", "playground", "run"],
    });
  if (evalsPage)
    evals.push({
      id: "datasets",
      label: "Datasets",
      href: `${root}/datasets`,
      icon: "datasets",
      keywords: ["cases", "rows", "eval cases", "rql"],
    });
  const agent: NavItem = {
    id: "agent",
    label: "Agent",
    href: `${root}/agent`,
    icon: "agent",
    shortcut: "k",
    keywords: ["project agent", "ask", "chat", "assistant", "threads"],
    section: "settings",
  };
  return [
    pick("overview"),
    group("fixes-group", "Improvements", "improvements", [pick("fixes"), ship]),
    health,
    ...stage("investigate", "Investigate", [
      pick("traces"),
      group("systems", "Systems", "projects", [
        { id: "all-systems", label: "All Systems", icon: "projects", href: `${root}/systems` },
        ...entityItems(root),
      ]),
      pick("intents"),
      group("insights", "Insights", "self-corrections", [
        tasks,
        selfCorrections,
        ...(hallucinations ? [hallucinationsItem(root)] : []),
        ...(agentFeedback ? [agentFeedbackItem(root)] : []),
        ...(sentiment ? [sentimentItem(root)] : []),
      ]),
      group("dashboards-group", "Dashboards", "dashboards", [
        {
          id: "dashboards",
          label: "List",
          icon: "dashboards",
          href: `${root}/dashboards`,
          keywords: ["widgets", "charts", "metrics"],
        },
        {
          id: "explore",
          label: "Explore",
          icon: "explore",
          href: `${root}/explore`,
          keywords: ["query", "analyze", "charts", "funnel", "flow"],
        },
      ]),
    ]),
    ...stage("setup", "Set up", [
      ...(evals.length ? [group("evals", "Evals", "evals", evals)] : []),
      group("monitoring", "Monitoring", "alerts", [
        {
          id: "scorers",
          label: "Scorers",
          href: `${root}/scorers`,
          icon: "scorers",
          keywords: ["scores", "judge"],
        },
        {
          id: "alerts",
          label: "Alerts",
          icon: "alerts",
          href: `${root}/alerts`,
          keywords: ["threshold", "notifications", "slack", "monitors"],
        },
      ]),
      pick("catalog"),
      ...setupRows,
    ]),
    ...classic.filter((item) => item.section?.startsWith("group:")),
    pick("mcp-setup"),
    agent,
    pick("settings"),
  ];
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

/** Agent feedback (`agentFeedback`): what agents report about their own tools, an Insights page. */
function agentFeedbackItem(root: string): NavItem {
  return {
    id: "health-agent-feedback",
    label: "Agent feedback",
    href: `${root}/health/agent-feedback`,
    icon: "agent-feedback",
    keywords: ["feedback", "give_feedback", "reports", "tool problems", "complaints"],
  };
}

/** Sentiment analysis (`sentimentAnalysis`, RC-357), a child of Insights. */
function sentimentItem(root: string): NavItem {
  return {
    id: "traces-sentiment",
    label: "Sentiment",
    href: `${root}/traces/sentiment`,
    icon: "traces",
    keywords: ["satisfaction", "sentiment", "satisfied", "unsatisfied", "how people took it"],
  };
}

/** Systems detected from traces. */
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
      id: "workflows",
      label: "Workflows",
      icon: "tasks",
      href: `${root}/workflows`,
      keywords: ["pipelines"],
    },
    {
      id: "mcp-servers",
      label: "MCP Servers",
      href: `${root}/mcp`,
      icon: "traces",
      keywords: ["mcp", "model context protocol", "servers", "tools", "latency", "errors"],
    },
  ];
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
    below("catalogs/skills", "Skills", "Context", ["instructions"]);
    below("improvement/adaptive-ranking", "Adaptive Ranking", "Context", [
      "ranking",
      "boost",
      "recall",
    ]);
    below("settings/api-keys", "API keys", "Settings", ["sdk", "token", "credentials", "connect"]);
    below("settings/danger", "Danger zone", "Settings", ["delete project"]);
    below("calibration", "Experiments", "Context", ["calibration", "comparison", "shadow"]);
    below("quality", "Quality", "Context", ["misses", "descriptions", "match quality"]);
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
  return [
    ...mergeSamePage(pages),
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

/** One entry per page: the first keeps its name, and a later one adds its name and words to it. */
function mergeSamePage(pages: readonly CommandEntry[]): CommandEntry[] {
  const byHref = new Map<string, CommandEntry>();
  for (const entry of pages) {
    const kept = byHref.get(entry.href);
    if (!kept) {
      byHref.set(entry.href, entry);
      continue;
    }
    const words = [...(kept.keywords ?? []), entry.label, ...(entry.keywords ?? [])];
    byHref.set(entry.href, { ...kept, keywords: [...new Set(words)] });
  }
  return [...byHref.values()];
}

function matches(pathname: string, path: string): boolean {
  return pathname === path || pathname.startsWith(`${path}/`);
}

/** Where `g` then `key` goes, or null when no rail item owns the key. */
export function shortcutHref(items: readonly NavItem[], key: string): string | null {
  const target = key.toLowerCase();
  for (const item of flattenNav(items)) {
    if (item.shortcut === target) return item.href;
    if (item.tabShortcut?.key === target) return item.tabShortcut.href;
  }
  return null;
}

/** The shortcuts card's jumps: each key once, named after what `g` then the key opens. */
export function shortcutJumps(items: readonly NavItem[]): { key: string; label: string }[] {
  const jumps = new Map<string, string>();
  for (const item of flattenNav(items)) {
    if (item.shortcut && !jumps.has(item.shortcut)) jumps.set(item.shortcut, item.label);
    const tab = item.tabShortcut;
    if (tab && !jumps.has(tab.key)) jumps.set(tab.key, tab.label);
  }
  return [...jumps].map(([key, label]) => ({ key, label }));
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
