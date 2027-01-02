import { notFound, redirect } from "next/navigation";
import { readOverviewSetup } from "@/app/(console)/project/[projectId]/overview-reads";
import { stepAddress } from "@/lib/console/onboarding/plan/address";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { loadOrFallback } from "@/lib/platform/resilient-read";

export const metadata = { title: "Set up your project" };

// Not validated for instant navigation, like `/onboarding`: the root layout blocks above every
// page, and this one only sends the person on.
export const instant = false;

type Props = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * The setup of a project is cards on its Overview. This address had one page for each step before
 * them, and the CLI, Slack, GitHub and saved links can still name it: it leads to the card of the
 * step, or to the page of the console that does it (`stepAddress`).
 */
export default async function OnboardingStepPage({ params, searchParams }: Props) {
  if (!(await dbConfigured())) notFound();
  const { projectId } = await params;
  const { project, organization } = await requireProjectScope(projectId);
  const read = await loadOrFallback({
    operation: "onboarding_setup",
    distinctId: `project:${project.id}`,
    fallback: null,
    load: () => readOverviewSetup(project.id),
  });
  redirect(
    stepAddress(
      await searchParams,
      { projectId: project.id, organizationSlug: organization.slug },
      read?.setup ?? null,
    ),
  );
}
