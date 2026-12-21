import type {
  NavItem as EditionNavItem,
  OrganizationNavItem,
  ProjectNavGroup,
} from "@/lib/composition/ports";
import type { ConsoleAccount, ConsoleOrganization, ConsoleProject } from "@/lib/console/shell-data";
import type { ThemeChoice } from "@/lib/console/theme/theme";
import {
  activeNavItemId,
  commandEntries,
  consoleNav,
  findProject,
  type NavItem,
  organizationSlugFromPath,
  projectIdFromPath,
  projectRoot,
  railParts,
  shellOrganization,
  visibleOrganizationNav,
} from "./navigation";

/** Who reads, and where: the session's part of the shell. The switcher and the account wait for it. */
export type ShellSession = {
  /** The session's active organization: the shell's fallback when the route names none. */
  organizationName: string | null;
  organizationSlug: string | null;
  /** Every organization the reader belongs to; the frame shows the one `shellOrganization` picks. */
  organizations: ConsoleOrganization[];
  /** The projects of every organization the reader belongs to. */
  projects: ConsoleProject[];
  /** Null without a session. */
  account: ConsoleAccount | null;
  /** The reader's stored theme choice. */
  theme: ThemeChoice;
};

/** The rail's switches, per organization. Read after the session; the rail waits for them. */
export type ShellSwitches = {
  /** The edition's `hiddenOrganizationNav` paths, per organization slug. */
  hiddenOrganizationNav: Record<string, readonly string[]>;
  /** `sentimentAnalysis` (RC-357): the organizations whose projects show Sentiment under Insights. */
  sentimentOrganizations?: readonly string[];
  /** `hallucinationDetection`: the organizations whose projects show Hallucinations under Insights. */
  hallucinationOrganizations?: readonly string[];
  /** The organizations with `sandboxes` on: their rail shows Sandboxes. */
  sandboxOrganizations?: readonly string[];
  /** The organizations with `evals` on: their rail shows Evals. */
  evalsOrganizations?: readonly string[];
  /** The organizations with `clientCache` on: their rail prefetches Catalog and Settings. */
  clientCacheOrganizations?: readonly string[];
};

/** The edition's pages in the rail: known before anything is read. */
export type ShellNav = {
  /** Destinations the edition adds (`composition.nav`). */
  editionNav: readonly EditionNavItem[];
  /** Organization pages the edition adds (`composition.organizationNav`). */
  organizationNav: readonly OrganizationNavItem[];
  /** Project page groups the edition adds (`composition.projectNav`). */
  projectNav: readonly ProjectNavGroup[];
};

/**
 * What the shell shows for a path, in the order its reads land: the scope once the session is in
 * (the switcher, the account), then the rail once the organization's switches are (upstream's
 * `AppFrame`, which decided all of it at once).
 */

export type ShellScope = {
  /** The open project, when the reader belongs to it. */
  project: ConsoleProject | undefined;
  organization: ConsoleOrganization | undefined;
  organizationSlug: string | null;
  organizationName: string | null;
  /** The shown organization's projects. */
  projects: readonly ConsoleProject[];
};

/** Upstream's choice: the project's organization, else the route's, else the active one. */
export function shellScope(session: ShellSession, pathname: string): ShellScope {
  const project = findProject(session.projects, projectIdFromPath(pathname));
  const organization = shellOrganization(
    session.organizations,
    session.projects,
    pathname,
    session.organizationSlug,
  );
  return {
    project,
    organization,
    organizationSlug: organization?.slug ?? session.organizationSlug,
    organizationName: organization?.name ?? session.organizationName,
    projects: organization
      ? session.projects.filter((candidate) => candidate.organizationId === organization.id)
      : session.projects,
  };
}

export type ShellRail = {
  items: NavItem[];
  activeId: string | null;
  /** Inside a project ⌘K reaches the organization's pages too. */
  organizationItems: NavItem[];
};

export function shellRail(
  scope: ShellScope,
  switches: ShellSwitches,
  nav: ShellNav,
  pathname: string,
): ShellRail {
  const { organization, organizationSlug, project } = scope;
  const on = (ids: readonly string[] | undefined) =>
    Boolean(organization && ids?.includes(organization.id));
  const organizationNav = visibleOrganizationNav(
    nav.organizationNav,
    (organizationSlug && switches.hiddenOrganizationNav[organizationSlug]) || [],
  );
  const sentiment = Boolean(
    organization && switches.sentimentOrganizations?.includes(organization.id),
  );
  const hallucinations = Boolean(
    organization && switches.hallucinationOrganizations?.includes(organization.id),
  );
  const railItems = consoleNav({
    projectId: project?.id,
    organizationSlug: organizationSlug ?? undefined,
    additions: nav.editionNav,
    organizationAdditions: organizationNav,
    projectGroups: nav.projectNav,
    sentiment,
    hallucinations,
    sandboxPage: on(switches.sandboxOrganizations),
    evalsPage: on(switches.evalsOrganizations),
  });
  const items =
    project && on(switches.clientCacheOrganizations)
      ? withContentPrefetch(railItems, project.id)
      : railItems;
  const organizationItems = project
    ? consoleNav({
        projectId: undefined,
        organizationSlug: organizationSlug ?? undefined,
        additions: nav.editionNav,
        organizationAdditions: organizationNav,
      })
    : [];
  return {
    items,
    activeId: activeNavItemId(pathname, items),
    organizationItems,
  };
}

/** The project's pages whose content a prefetch carries (`clientCache`): Catalog and Settings. */
const CONTENT_PREFETCH_PAGES = [
  "/catalogs",
  "/catalogs/prompts",
  "/catalogs/tools",
  "/catalogs/models",
  "/settings",
];

/** The rail with its links to those pages marked. */
function withContentPrefetch(items: readonly NavItem[], projectId: string): NavItem[] {
  const hrefs = new Set(CONTENT_PREFETCH_PAGES.map((page) => `${projectRoot(projectId)}${page}`));
  const mark = (item: NavItem): NavItem => ({
    ...item,
    ...(hrefs.has(item.href) ? { prefetchContent: true } : {}),
    ...(item.children ? { children: item.children.map(mark) } : {}),
  });
  return items.map(mark);
}

/** ⌘K's pages and projects for the rail being shown. */
export function shellEntries(scope: ShellScope, rail: ShellRail, pathname: string) {
  return commandEntries({
    items: rail.items,
    organizationItems: rail.organizationItems,
    projectId: scope.project?.id,
    projects: scope.projects,
    pathname,
    organizationSlug: scope.organizationSlug ?? undefined,
  });
}

/**
 * The rail the path will show, before anything is read: every switch off, which is what most
 * organizations have. The rail's placeholder draws it, so the rows land where they were drawn.
 */
export function railShape(nav: ShellNav, pathname: string): { list: NavItem[]; footer: NavItem[] } {
  return railParts(
    consoleNav({
      projectId: projectIdFromPath(pathname),
      organizationSlug: organizationSlugFromPath(pathname),
      additions: nav.editionNav,
      organizationAdditions: nav.organizationNav,
      projectGroups: nav.projectNav,
    }),
  );
}
