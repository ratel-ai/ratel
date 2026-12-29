import { buttonVariants } from "@ratel/design-system/button-variants";
import { PageBody } from "@ratel/design-system/page-header";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import { cache } from "react";
import { startProjectCreationAction } from "@/app/(console)/org/[orgSlug]/actions";
import { organizationRoot } from "@/lib/console/navigation";
import { newProjectInput, projectUse } from "@/lib/console/new-project";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import {
  PROJECT_SEARCH_PARAM,
  projectListItems,
  projectUsageLabel,
} from "@/lib/console/settings/projects";
import { billingSelfServe } from "@/lib/platform/entitlements";
import {
  PROJECT_LIMIT_PARAM,
  PROJECT_LIMIT_TOLD_VALUE,
  PROJECT_LIMIT_VALUE,
  projectCapacity,
  projectLimitMessage,
} from "@/lib/platform/projects/capacity";
import { listProjectsForOrganization } from "@/lib/platform/projects/queries";
import { NewProjectButton } from "./NewProjectButton";
import { ProjectsList } from "./ProjectsList";
import { RefusedNewProject } from "./RefusedNewProject";

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/** The organization's projects and its plan's cap, once per request (the action and the body). */
const readProjects = cache(async (slug: string) => {
  const { organization } = await requireOrganizationScope(slug);
  const projects = await listProjectsForOrganization(organization.id);
  return { organization, projects, capacity: projectCapacity(organization, projects) };
});

/**
 * "New project", the organization home's one primary action, in its header. At the plan's cap it
 * is off, unless an edition's hook answers it, and the body's notice says why.
 */
export async function NewProject({ slug }: { slug: string }) {
  const { organization, capacity } = await readProjects(slug);
  return (
    <NewProjectButton
      action={startProjectCreationAction.bind(null, organization.slug)}
      input={newProjectInput(organization, projectUse(capacity))}
    />
  );
}

/**
 * The organization's home: its projects, searchable. At the plan's cap a single notice says why
 * New project is off and what to do (upgrade, where the workspace can change its own plan). The
 * page draws the header, with `NewProject`.
 */
export async function ProjectsPage({
  slug,
  searchParams,
}: {
  slug: string;
  searchParams: SearchParams;
}) {
  const { organization, projects, capacity } = await readProjects(slug);
  const billingEnabled = billingSelfServe(organization);
  // Set by whichever surface refused: the action behind the button, or /onboarding.
  const limitParam = first(searchParams[PROJECT_LIMIT_PARAM]);
  const refused = limitParam === PROJECT_LIMIT_VALUE || limitParam === PROJECT_LIMIT_TOLD_VALUE;

  const input = newProjectInput(organization, projectUse(capacity));

  return (
    <PageBody className="*:min-w-0">
      {capacity.atCap && refused ? <RefusedNewProject input={input} /> : null}
      {capacity.atCap || refused ? (
        <Callout
          tone={refused ? "warning" : "info"}
          title={refused ? "You're at your plan's project limit" : undefined}
          action={
            billingEnabled ? (
              <Link
                href={`${organizationRoot(organization.slug)}/billing`}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                See plans
              </Link>
            ) : null
          }
        >
          {projectLimitMessage(capacity)} Delete a project{billingEnabled ? " or upgrade" : ""} to
          add another.
        </Callout>
      ) : null}
      <ProjectsList
        projects={projectListItems(projects)}
        usage={projectUsageLabel(capacity)}
        usageNote={
          capacity.hasDemoProject ? "The demo project doesn't count toward the limit." : null
        }
        initialQuery={first(searchParams[PROJECT_SEARCH_PARAM])}
        emptyAction={
          <NewProjectButton
            action={startProjectCreationAction.bind(null, organization.slug)}
            input={input}
          />
        }
      />
    </PageBody>
  );
}
