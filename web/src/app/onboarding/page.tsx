import { redirect } from "next/navigation";
import { after } from "next/server";
// Fills the onboarding's sample seams (`sample-seams.ts`): the sample then has its agent's cards.
import "@/lib/agents/demo/sample";
import { CelebrationBadger } from "@/components/console/badgers/honeybadgers";
import { FLOW_MAIN } from "@/components/console/onboarding/flow/OnboardingFlowView";
import { LegacyOnboardingBackground } from "@/components/console/onboarding/LegacyOnboardingBackground";
import { OnboardingBackground } from "@/components/console/onboarding/OnboardingBackground";
import { composition } from "@/lib/composition";
import { onboardingFlowEnabled } from "@/lib/console/onboarding/flow/gate";
import { readNamingFlow } from "@/lib/console/onboarding/flow/readers";
import { firstRun } from "@/lib/console/onboarding/flow/steps";
import { ensureSampleProject } from "@/lib/console/onboarding/provision-sample";
import { workspaceNameAsked } from "@/lib/console/onboarding/workspace-name";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import { apiUrl } from "@/lib/platform/app-config";
import { dbConfigured } from "@/lib/platform/db/request";
import { billableProjectCount, checkQuota } from "@/lib/platform/entitlements";
import { PROJECT_LIMIT_PARAM, PROJECT_LIMIT_VALUE } from "@/lib/platform/projects/capacity";
import { listProjectsForOrganization } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import { CreateProjectForm } from "./CreateProjectForm";
import { LegacyCreateProjectForm } from "./LegacyCreateProjectForm";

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
  // Where this edition's SDK snippets point, so a self-hosted deployment's reveal
  // names its own ingest endpoint.
  const ingestUrl = apiUrl("/traces");
  const requestedOrganization = (await searchParams).organization;
  let formOrganization:
    | { id: string; name: string; slug: string; isFirstProject: boolean }
    | undefined;
  // With the flow on, the workspace's name beside the project's, prefilled, when this person is
  // the one to name it (`workspaceNameAsked`); null otherwise.
  let workspaceName: string | null = null;
  // The "is ready" step of the onboarding flow (`onboardingFlow`, decided for the organization and
  // the person), else the step from before the switch. Without a session, the step from before.
  let readyStep = false;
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
  // via `useActionState` (LegacyCreateProjectForm's reveal; with the switch on,
  // CreateProjectForm hands it to the flow's traces step in memory). So `createProjectAction`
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
      readyStep = await onboardingFlowEnabled({
        organizationId: organization.id,
        actor: ctx.user.externalId,
      });
      if (readyStep) {
        const subject = { organizationId: organization.id, actor: ctx.user.externalId };
        // An organization with no project gets its sample project now, after this response: it
        // is there when the person reaches the sample step, and the naming step never waits for
        // it. The provisioner claims the organization's one seed first, so a reload seeds nothing.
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
            ? () => port.proposal({ organizationId: organization.id, externalId: subject.actor })
            : undefined,
          personName: ctx.user.name,
        });
      }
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
  // The edition's backdrop and badge (upstream's Lightfall streaks and dot-matrix orb), else the
  // core's: the soft light with the switch on, the static dot field without.
  const art = ui?.OnboardingArt;
  const Backdrop = art?.Backdrop ?? (readyStep ? OnboardingBackground : LegacyOnboardingBackground);
  const page = (
    <main
      className={
        readyStep
          ? FLOW_MAIN
          : "relative flex min-h-dvh items-center justify-center px-4 py-10 sm:py-16"
      }
    >
      {/* A level and a step only on the flow: an edition keeps its old backdrop without them. */}
      <Backdrop {...(readyStep ? { level: 0, step: "name" } : {})} />
      {readyStep ? (
        // The naming step; the flow's steps follow at `/onboarding/<projectId>`.
        <div className="relative z-10 w-full">
          <CreateProjectForm
            organization={formOrganization}
            total={namingTotal}
            workspaceName={workspaceName}
          />
        </div>
      ) : (
        // The naming step keeps itself to `max-w-lg`; the key reveal spends the full width so its
        // key and quickstart clear the fold.
        <div className="relative z-10 w-full max-w-4xl">
          <LegacyCreateProjectForm
            ingestUrl={ingestUrl}
            keyIssuedCameo={
              <CelebrationBadger className="relative h-full w-full object-contain text-cream-dim drop-shadow-[0_14px_28px_color-mix(in_srgb,var(--ds-shadow-ink)_70%,transparent)]" />
            }
            organization={formOrganization}
            emblem={art ? <art.Emblem /> : undefined}
            keyIssuedEmblem={art ? <art.Emblem tone="mint" /> : undefined}
          />
        </div>
      )}
    </main>
  );
  return ConsoleAccessGate ? <ConsoleAccessGate>{page}</ConsoleAccessGate> : page;
}
