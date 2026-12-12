import { cookies } from "next/headers";
import type { ComponentType, ReactNode } from "react";
import { AppFrame } from "@/components/console/shell/AppFrame";
import { ProjectSwitcher } from "@/components/console/shell/ProjectSwitcher";
import { SignOutItem } from "@/components/console/shell/SignOutItem";
import type { ShellSession, ShellSwitches } from "@/components/console/shell/types";
import { agentsOrganizationIds } from "@/lib/agents/gate";
import { composition, OSS_EDITION } from "@/lib/composition";
import { consoleRevampOrganizationIds } from "@/lib/console/revamp-gate";
import { type ConsoleProject, getConsoleScope } from "@/lib/console/shell-data";
import {
  parseSidebarCollapsedCookie,
  SIDEBAR_COLLAPSED_COOKIE,
} from "@/lib/console/sidebar-cookie";
import { getThemeChoice } from "@/lib/console/theme/server";
import type { EditionUi } from "@/lib/contracts/composition";
import { productName } from "@/lib/platform/product-name";
import { hallucinationOrganizationIds } from "@/lib/readings/trace-signals/hallucinations/gate";
import { sentimentOrganizationIds } from "@/lib/readings/trace-signals/outcomes/gate";
import { evalsOrganizationIds } from "@/lib/views/evals/gate";
import { overviewSetupOrganizationIds } from "@/lib/views/overview-layout/setup-gate";
import { entityPagesOrganizationIds } from "@/lib/views/project-entities/nav";
import { sandboxOrganizationIds } from "@/lib/views/sandboxes/gate";

/**
 * The console's rail and page. Nothing is awaited but the request's cookie: the frame (the rail's
 * edges, search, the page) draws at once, the page starts at once, and the rail's parts stream in
 * as their reads land: the switcher and the account with the session, the rail's links with the
 * organization's switches.
 */
export async function ConsoleShell({ ui, children }: { ui?: EditionUi; children: ReactNode }) {
  const cookieStore = await cookies();
  const scope = getConsoleScope();
  const session = readSession(ui, scope);
  const switches = session.then(({ organizations }) => readSwitches(ui, organizations));
  const AccountMenuItems = ui?.AccountMenuItems;
  const AccountMenuEndItems = ui?.AccountMenuEndItems;
  const ConsoleBoundary = ui?.ConsoleBoundary;
  const ConsoleOverlays = ui?.ConsoleOverlays;
  const ScopeSwitcher = ui?.ScopeSwitcher;
  return (
    <>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[100] focus:rounded-md focus:border focus:border-line focus:bg-overlay focus:px-3 focus:py-2 focus:text-sm focus:text-fg focus:outline-none focus:ring-2 focus:ring-focus"
      >
        Skip to content
      </a>
      <AppFrame
        data={{ session, switches }}
        statics={{
          editionNav: composition.nav,
          organizationNav: composition.organizationNav,
          projectNav: composition.projectNav,
          productName: productName(),
          scopeSwitcher: ScopeSwitcher
            ? {
                expanded: (
                  <EditionSwitcher scope={scope} Switcher={ScopeSwitcher} collapsed={false} />
                ),
                collapsed: <EditionSwitcher scope={scope} Switcher={ScopeSwitcher} collapsed />,
              }
            : null,
          accountMenuItems: AccountMenuItems ? <AccountMenuItems /> : null,
          accountMenuEndItems: AccountMenuEndItems ? (
            <AccountMenuEndItems />
          ) : composition.edition === OSS_EDITION ? (
            <SignOutItem />
          ) : null,
          overlays: ConsoleOverlays ? <ConsoleOverlays /> : null,
          commandActions: ui?.commandActions ?? [],
          initiallyCollapsed: parseSidebarCollapsedCookie(
            cookieStore.get(SIDEBAR_COLLAPSED_COOKIE)?.value,
          ),
        }}
      >
        {ConsoleBoundary ? <ConsoleBoundary>{children}</ConsoleBoundary> : children}
      </AppFrame>
    </>
  );
}

type Scope = ReturnType<typeof getConsoleScope>;

/** The session's part: who reads, their organizations and projects, their account and theme. */
async function readSession(ui: EditionUi | undefined, scope: Scope): Promise<ShellSession> {
  const [read, accountNote, theme] = await Promise.all([
    scope,
    ui?.accountNote?.(),
    getThemeChoice(),
  ]);
  return {
    organizationName: read?.organizationName ?? null,
    organizationSlug: read?.organizationSlug ?? null,
    // Every organization the reader belongs to and their projects: the frame picks the one shown.
    organizations: read?.organizations ?? [],
    projects: read?.memberProjects ?? [],
    account: read?.account ? { ...read.account, note: accountNote ?? null } : null,
    theme,
  };
}

/** The organization gates and the edition's hidden nav all need only the organizations: one wait. */
async function readSwitches(
  ui: EditionUi | undefined,
  organizations: ShellSession["organizations"],
): Promise<ShellSwitches> {
  const [
    entityPagesOrganizations,
    sandboxOrganizations,
    evalsOrganizations,
    agentOrganizations,
    sentimentOrganizations,
    hallucinationOrganizations,
    hiddenOrganizationNav,
    overviewSetupOrganizations,
    consoleRevampOrganizations,
  ] = await Promise.all([
    entityPagesOrganizationIds(organizations),
    sandboxOrganizationIds(organizations),
    evalsOrganizationIds(organizations),
    agentsOrganizationIds(organizations),
    sentimentOrganizationIds(organizations).catch(() => []),
    hallucinationOrganizationIds(organizations).catch(() => []),
    hiddenNavByOrganization(ui?.hiddenOrganizationNav, organizations),
    overviewSetupOrganizationIds(organizations).catch(() => []),
    consoleRevampOrganizationIds(organizations).catch(() => []),
  ]);
  return {
    hiddenOrganizationNav,
    entityPagesOrganizations,
    sandboxOrganizations,
    evalsOrganizations,
    agentOrganizations,
    sentimentOrganizations,
    hallucinationOrganizations,
    overviewSetupOrganizations,
    consoleRevampOrganizations,
  };
}

/**
 * The edition's switcher once the session is read; the project switcher without a session, as
 * before. The rail's Suspense around it holds the switcher's placeholder meanwhile.
 */
async function EditionSwitcher({
  scope,
  Switcher,
  collapsed,
}: {
  scope: Scope;
  Switcher: ComponentType<{ projects: readonly ConsoleProject[]; collapsed: boolean }>;
  collapsed: boolean;
}) {
  const read = await scope;
  if (read) return <Switcher projects={read.memberProjects} collapsed={collapsed} />;
  return (
    <ProjectSwitcher
      organizationName={null}
      organizationSlug={null}
      projects={[]}
      project={undefined}
      collapsed={collapsed}
    />
  );
}

/** The edition's nav items hidden in each organization, by its slug; none without the hook. */
async function hiddenNavByOrganization(
  hiddenOrganizationNav: EditionUi["hiddenOrganizationNav"],
  organizations: ReadonlyArray<{ slug: string }>,
): Promise<Record<string, readonly string[]>> {
  if (!hiddenOrganizationNav) return {};
  return Object.fromEntries(
    await Promise.all(
      organizations.map(async ({ slug }) => [slug, await hiddenOrganizationNav(slug)] as const),
    ),
  );
}
