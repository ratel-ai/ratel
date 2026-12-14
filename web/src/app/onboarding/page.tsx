import { redirect } from "next/navigation";
import { after } from "next/server";
// Fills the onboarding's sample seams (`sample-seams.ts`): the sample then has its agent's cards.
import "@/lib/agents/demo/sample";
import { FLOW_MAIN } from "@/components/console/onboarding/flow/OnboardingFlowView";
import { OnboardingBackground } from "@/components/console/onboarding/OnboardingBackground";
import { composition } from "@/lib/composition";
import { readNamingFlow } from "@/lib/console/onboarding/flow/readers";
import { firstRun } from "@/lib/console/onboarding/flow/steps";
import { ensureSampleProject } from "@/lib/console/onboarding/provision-sample";
import { workspaceNameAsked } from "@/lib/console/onboarding/workspace-name";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { billableProjectCount, checkQuota } from "@/lib/platform/entitlements";
import { PROJECT_LIMIT_PARAM, PROJECT_LIMIT_VALUE } from "@/lib/platform/projects/capacity";
import { listProjectsForOrganization } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import { CreateProjectForm } from "./CreateProjectForm";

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
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const requestedOrganization = (await searchParams).organization;
  let formOrganization:
    | { id: string; name: string; slug: string; isFirstProject: boolean }
    | undefined;
  // The workspace's name beside the project's, prefilled, when this person is the one to name it
  // (`workspaceNameAsked`); null otherwise.
  let workspaceName: string | null = null;
  // The flow's steps beside the naming step, while the project does not exist yet.
  let namingTotal = 1;

  // Guard: this screen only makes sense when the account can actually create a
  // project. If it's already at its plan's project cap, there's nothing to set up
  // here — reaching this page (typically via the browser back button) would
  // otherwise show a form that can only fail on submit. Send them to their
  // projects instead. Accounts with room (every one in this edition) fall through
  // to the form.
  //
  // Note: the create → API-key-reveal flow relies on this page NOT re-rendering
  // on the server after a project is created — the key is shown once, client-side,
  // via `useActionState` (CreateProjectForm hands it to the flow's traces step in memory). So `createProjectAction`
  // must not revalidate this route: a re-render here would hit this guard (now at
  // cap) and redirect away before the key is ever displayed.
  if (await dbConfigured()) {
    const ctx = await getSessionContext();
    if (ctx) {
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
      // there when the person reaches the sample step, and the naming step never waits for it.
      // The provisioner claims the organization's one seed first, so a reload seeds nothing.
      const sampleComing = projects.length === 0;
      if (sampleComing) {
        const externalId = ctx.user.externalId;
        after(() => ensureSampleProject({ organization, externalId }));
      }
      namingTotal = firstRun(
        await readNamingFlow({ organizationId: organization.id, sampleComing }),
      ).steps.length;
      const port = composition.workspaceName;
      workspaceName = await workspaceNameAsked({
        ownProjects: projects.filter((project) => !project.isDemo).length,
        role,
        proposal: port
          ? () =>
              port.proposal({ organizationId: organization.id, externalId: ctx.user.externalId })
          : undefined,
        personName: ctx.user.name,
      });
      formOrganization = {
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        isFirstProject: projects.length === 0,
      };
    }
  }

  const ui = await composition.ui?.();
  const ConsoleAccessGate = ui?.ConsoleAccessGate;
  // The edition's backdrop (upstream's Lightfall streaks), else the core's soft light.
  const Backdrop = ui?.OnboardingArt?.Backdrop ?? OnboardingBackground;
  const page = (
    <main className={FLOW_MAIN}>
      <Backdrop level={0} step="name" />
      {/* The naming step; the flow's steps follow at `/onboarding/<projectId>`. */}
      <div className="relative z-10 w-full">
        <CreateProjectForm
          organization={formOrganization}
          total={namingTotal}
          workspaceName={workspaceName}
        />
      </div>
    </main>
  );
  return ConsoleAccessGate ? <ConsoleAccessGate>{page}</ConsoleAccessGate> : page;
}
