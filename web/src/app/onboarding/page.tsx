import { redirect } from "next/navigation";
import { after } from "next/server";
// Fills the onboarding's sample seams (`sample-seams.ts`): the sample then has its agent's cards.
import "@/lib/agents/demo/sample";
import { readBeforeProject } from "@/lib/agents/cards/setup-wiring";
import { composition } from "@/lib/composition";
import { PASSED_PARAM } from "@/lib/console/onboarding/plan/address";
import { ensureSampleProject } from "@/lib/console/onboarding/provision-sample";
import { workspaceNameAsked } from "@/lib/console/onboarding/workspace-name";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { billableProjectCount, checkQuota } from "@/lib/platform/entitlements";
import { PROJECT_LIMIT_PARAM, PROJECT_LIMIT_VALUE } from "@/lib/platform/projects/capacity";
import { listProjectsForOrganization } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import { cardLook } from "@/lib/views/home/card-look-gate";
import { onboardingScreen } from "./screen";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = {
  title: "New project",
};

/**
 * The first-run screen: outside the console shell on purpose (no rail, a full-bleed backdrop),
 * so it sits at `app/onboarding` as upstream does. The root layout gives it fonts and the app
 * config. An edition's access gate wraps it, as it wraps the console.
 */
export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const requestedOrganization = query.organization;
  // No database or no session: nothing here can work, so the console entry (`/`) says why. The
  // proxy already sends a signed-out page load to the login; this covers a session it let through
  // that does not resolve.
  if (!(await dbConfigured())) redirect("/");
  const ctx = await getSessionContext();
  if (!ctx) redirect("/");

  // Guard: this screen only makes sense when the account can actually create a
  // project. If it's already at its plan's project cap, there's nothing to set up
  // here — reaching this page (typically via the browser back button) would
  // otherwise show a form that can only fail on submit. Send them to their
  // projects instead. Accounts with room (every one in this edition) fall through
  // to the form.
  //
  // Note: the create → API-key-reveal flow relies on this page NOT re-rendering
  // on the server after a project is created — the key is shown once, client-side,
  // via `submitProject` (WelcomeCard keeps it in the tab for the traces card). So `createProjectAction`
  // must not revalidate this route: a re-render here would hit this guard (now at
  // cap) and redirect away before the key is ever displayed.
  // Upstream's: a requested organization is any the reader belongs to, else a 404.
  const { organization, role } =
    typeof requestedOrganization === "string"
      ? await requireOrganizationScope(requestedOrganization)
      : ctx;
  const projects = await listProjectsForOrganization(organization.id);
  const quota = checkQuota(organization, "maxProjects", billableProjectCount(projects));
  if (!quota.ok) {
    await trackProductEvent(
      "quota_limit_hit",
      { externalId: ctx.user.externalId, orgId: organization.id },
      { limit: "maxProjects", cap: quota.limit },
    );
    redirect(
      `/org/${encodeURIComponent(organization.slug)}?${PROJECT_LIMIT_PARAM}=${PROJECT_LIMIT_VALUE}`,
    );
  }
  // An organization with no project gets its sample project now, after this response: it is
  // in the project switcher when the person is in the product, and this page never waits for it. The
  // provisioner claims the organization's one seed first, so a reload seeds nothing.
  if (projects.length === 0) {
    const externalId = ctx.user.externalId;
    after(() => ensureSampleProject({ organization, externalId }));
  }
  // The edition can put steps before the project; the core has the welcome card alone.
  const passed = [query[PASSED_PARAM] ?? []].flat();
  const look = await cardLook({ organizationId: organization.id, actor: ctx.user.externalId });
  const { step, ...progress } = await readBeforeProject(
    {
      organization,
      member: { externalId: ctx.user.externalId, role },
      restricted: await isRestrictedBySupportSession(),
      // The other looks show no count.
      counts: look === "deck",
    },
    passed,
  );
  const port = composition.workspaceName;
  // The workspace's name beside the project's, prefilled, when this person is the one to name it
  // (`workspaceNameAsked`); null otherwise.
  const workspaceName = await workspaceNameAsked({
    ownProjects: projects.filter((project) => !project.isDemo).length,
    role,
    proposal: port
      ? () => port.proposal({ organizationId: organization.id, externalId: ctx.user.externalId })
      : undefined,
    personName: ctx.user.name,
  });
  return onboardingScreen({
    step,
    progress,
    organization: {
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      isFirstProject: !projects.some((project) => !project.isDemo),
    },
    workspaceName,
    look,
  });
}
