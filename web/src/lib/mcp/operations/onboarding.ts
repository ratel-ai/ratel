import { z } from "zod";
// Fills the onboarding's sample seams (`sample-seams.ts`): the flow then has its sample step.
import "@/lib/agents/demo/sample";
import { readProjectSetup } from "@/lib/agents/cards/setup-wiring";
import { composition } from "@/lib/composition";
import { projectRoot } from "@/lib/console/navigation";
import { createProjectWithoutKey } from "@/lib/console/onboarding/create-first-project";
import {
  CONNECT_COMMAND,
  ONBOARDING_SETUP_GUIDE,
  STEP_GUIDANCE,
  stepHref,
} from "@/lib/console/onboarding/flow/guidance";
import { readOnboardingFlow } from "@/lib/console/onboarding/flow/readers";
import { skipOnboardingSteps } from "@/lib/console/onboarding/flow/skip";
import { isOnboardingStep } from "@/lib/console/onboarding/flow/steps";
import { resolvePlan } from "@/lib/console/onboarding/plan/resolve";
import {
  type Setup,
  type SetupInput,
  type StatusFlow,
  type StatusStep,
  skippableSteps,
  statusFlow,
  statusOrder,
} from "@/lib/console/onboarding/plan/setup";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { forbidden, invalidParams, McpOperationError, notFound } from "@/lib/mcp/errors";
import { projectScoped, uuidParam } from "@/lib/mcp/operations/params";
import { type ConsoleLink, defaultConsoleLink } from "@/lib/mcp/operations/person-steps";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { apiKeyCreationRefusal } from "@/lib/platform/api-key-creation";
import { isDbConfigured } from "@/lib/platform/db/client";
import { checkQuota } from "@/lib/platform/entitlements";
import { getOrganizationById } from "@/lib/platform/organizations";
import {
  createProject,
  getProjectById,
  listProjectsForOrganization,
} from "@/lib/platform/projects/queries";
import { trackProductEvent } from "@/lib/platform/telemetry";

/**
 * The onboarding flow over MCP (console: `/onboarding`, `app/onboarding/actions.ts`). An agent
 * creates the project, reads which steps are left and who does each, and skips the ones the
 * person does not want. No tool here returns or takes a key: the agent
 * gets the project's key with `ratel connect`.
 */

type ProjectCreation =
  | { ok: false; error: string }
  | { ok: true; id: string; name: string; slug: string; organizationId: string };

export interface OnboardingOperationDeps {
  /** The console's project creation (name rules, plan cap, refusals), without a key. */
  createProject(input: {
    name: string;
    organizationId: string;
    externalId: string;
    /** The workspace's name, for its first project: the naming step's field. */
    workspaceName?: string;
  }): Promise<ProjectCreation>;
  project(projectId: string): Promise<{ id: string; name: string; organizationId: string } | null>;
  organizationSlug(organizationId: string): Promise<string | null>;
  /** The steps, and the setup as the caller sees it on the Overview (an API key: as an admin). */
  readFlow(
    project: { id: string; organizationId: string },
    member: SetupInput["member"],
  ): Promise<{ flow: StatusFlow; setup: Setup | null }>;
  /** The console's skip (`skipOnboardingSteps`): refuses the name step, then stores. */
  skip(
    projectId: string,
    step: string,
    skipped: boolean,
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  link: ConsoleLink;
}

export const defaultOnboardingOperationDeps: OnboardingOperationDeps = {
  createProject: async ({ name, organizationId, externalId, workspaceName }) => {
    const organization = await getOrganizationById(organizationId);
    const renameWorkspace = composition.workspaceName?.rename;
    return createProjectWithoutKey(
      { name, ...(workspaceName !== undefined ? { workspaceName } : {}) },
      {
        dbConfigured: isDbConfigured,
        // The tool checked the membership; there is no support session over MCP.
        session: async () => (organization ? { user: { externalId }, organization } : null),
        actingAs: async () => null,
        listProjects: (id) => listProjectsForOrganization(id),
        createProject: (input) => createProject(input),
        keyCreationRefusal: (id) => apiKeyCreationRefusal(id),
        checkQuota,
        track: trackProductEvent,
        ...(renameWorkspace ? { renameWorkspace } : {}),
      },
    );
  },
  project: async (projectId) => {
    const project = await getProjectById(projectId);
    return project
      ? { id: project.id, name: project.name, organizationId: project.organizationId }
      : null;
  },
  organizationSlug: async (organizationId) =>
    (await getOrganizationById(organizationId))?.slug ?? null,
  readFlow: async (project, member) => {
    const [flow, setup] = await Promise.all([
      readOnboardingFlow(project),
      readProjectSetup({
        projectId: project.id,
        organizationId: project.organizationId,
        member,
        restricted: false,
      }),
    ]);
    const { plan } = resolvePlan(composition.onboardingPlan);
    return { flow: statusFlow(flow, setup, statusOrder(plan)), setup };
  },
  skip: (projectId, step, skipped) => skipOnboardingSteps(projectId, [step], skipped),
  link: defaultConsoleLink,
};

/** One step as an agent reads it: a person's step as `personStep` with its console link. */
function stepView(
  step: StatusStep,
  ids: { projectId: string; organizationSlug: string | null },
  link: ConsoleLink,
) {
  // A step of the edition is a person's, on its card.
  if (step.words || !isOnboardingStep(step.id)) {
    const base = { id: step.id, title: step.words?.title ?? step.id, state: step.state };
    const url = step.state === "done" ? null : link(projectRoot(ids.projectId));
    return {
      ...base,
      ...(step.state === "todo" ? { personStep: step.words?.text ?? "" } : {}),
      ...(url ? { consoleUrl: url } : {}),
    };
  }
  const guidance = STEP_GUIDANCE[step.id];
  const base = { id: step.id, title: guidance.title, state: step.state };
  if (step.state === "done") return base;
  const url = ids.organizationSlug
    ? link(stepHref(step.id, { projectId: ids.projectId, organizationSlug: ids.organizationSlug }))
    : null;
  const consoleUrl = url ? { consoleUrl: url } : {};
  if (step.state === "skipped") return { ...base, ...consoleUrl };
  if (guidance.by === "person") return { ...base, personStep: guidance.action, ...consoleUrl };
  return {
    ...base,
    action: guidance.action,
    ...(guidance.command ? { command: guidance.command } : {}),
    ...(guidance.tools ? { tools: guidance.tools } : {}),
    ...consoleUrl,
  };
}

/** The setup card that a person sees in front on the Overview now; null when there is none. */
function cardView(setup: Setup | null, projectId: string, link: ConsoleLink) {
  if (!setup?.front) return null;
  const { front, index, total } = setup;
  const url = link(projectRoot(projectId));
  return {
    title: front.words.title,
    text: front.words.text,
    /** What onboarding_skip_step takes to skip it. */
    steps: front.covers,
    index,
    total,
    ...(url ? { consoleUrl: url } : {}),
  };
}

const titleOf = (step: StatusStep | undefined): string =>
  step?.words?.title ?? (isOnboardingStep(step?.id) ? STEP_GUIDANCE[step.id].title : "");

function summaryOf(name: string, flow: StatusFlow): string {
  const passed = flow.steps.filter((s) => s.state === "done" || s.state === "skipped").length;
  const head = `${name}: ${passed} of ${flow.steps.length} steps done or skipped`;
  if (flow.complete) return `${head}. Onboarding is complete.`;
  const running = flow.steps.filter((s) => s.state === "running").map((s) => s.id);
  const waiting = running.length > 0 ? ` Running: ${running.join(", ")}.` : "";
  return flow.next
    ? `${head}. Next: ${titleOf(flow.steps.find(({ id }) => id === flow.next))} (${flow.next}).${waiting}`
    : `${head}.${waiting}`;
}

async function flowResult(
  deps: OnboardingOperationDeps,
  { projectId, auth }: { projectId: string; auth: McpAuthContext },
) {
  const project = await deps.project(projectId);
  if (!project) throw notFound("project");
  const [{ flow, setup }, organizationSlug] = await Promise.all([
    deps.readFlow(project, memberOf(auth, project.organizationId)),
    deps.organizationSlug(project.organizationId),
  ]);
  return {
    summary: summaryOf(project.name, flow),
    project: { id: project.id, name: project.name },
    next: flow.next,
    complete: flow.complete,
    card: cardView(setup, projectId, deps.link),
    steps: flow.steps.map((step) => stepView(step, { projectId, organizationSlug }, deps.link)),
  };
}

function memberOf(auth: McpAuthContext, organizationId: string): SetupInput["member"] {
  if (auth.kind !== "oauth") return null;
  const role = auth.memberships.find((m) => m.organizationId === organizationId)?.role;
  return { externalId: auth.externalUserId, role: role === "admin" ? "admin" : "member" };
}

const STATUS_HINT =
  "Do the next step. Relay a personStep with its consoleUrl to the person, then go on with a step you can do. Call onboarding_status again after each step.";

export function onboardingOperations(
  deps: OnboardingOperationDeps = defaultOnboardingOperationDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "onboarding_setup_guide",
      domain: "onboarding",
      title: "Read the onboarding guide",
      description:
        "Use this tool first to set up Ratel for an agent: it returns, as Markdown, how to create the project, walk its onboarding steps with onboarding_status and connect the agent's folder with ratel connect.",
      keywords: ["onboarding", "set up", "setup guide", "get started", "first project"],
      scope: "none",
      mutates: false,
      contentAccess: "none",
      params: z.object({}),
      async execute() {
        return {
          data: { guide: ONBOARDING_SETUP_GUIDE },
          hint: "Follow it in order. Never ask the person for a key or a secret value.",
        };
      },
    }),
    defineOperation({
      id: "create_project",
      domain: "onboarding",
      title: "Create a project",
      description:
        "Creates a project (one agent) in an organization you belong to, with the console's rules and the plan's project limit. It returns the project, never a key: the agent's key comes from `npx @ratel-ai/cli connect`. Needs a signed-in person (OAuth), not a project API key.",
      keywords: ["create project", "new project", "new agent", "onboarding"],
      scope: "none",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        name: z
          .string()
          .min(1)
          .max(200)
          .describe("The project's name: the agent's, 2 to 60 characters."),
        organizationId: uuidParam()
          .optional()
          .describe("The organization. Optional when you belong to one only."),
        workspaceName: z
          .string()
          .max(200)
          .optional()
          .describe(
            "The workspace's name, for its first project, as the console's naming step asks the person who made it. Ignored once the workspace has a project; the edition may refuse it.",
          ),
      }),
      async execute(ctx, params) {
        if (ctx.auth.kind !== "oauth") {
          throw forbidden(
            "A project API key reaches one project and cannot create another. Sign in as a person (OAuth) to create a project.",
          );
        }
        const { memberships, externalUserId } = ctx.auth;
        const organizationId =
          params.organizationId ??
          (memberships.length === 1 ? memberships[0]?.organizationId : null);
        if (!organizationId) {
          throw invalidParams(
            `organizationId is required: you belong to ${memberships.length} organizations (${memberships.map((m) => `${m.organization.slug} ${m.organizationId}`).join(", ")}).`,
          );
        }
        if (!memberships.some((m) => m.organizationId === organizationId)) {
          throw notFound("organization");
        }
        const created = await deps.createProject({
          name: params.name,
          organizationId,
          externalId: externalUserId,
          ...(params.workspaceName !== undefined ? { workspaceName: params.workspaceName } : {}),
        });
        if (!created.ok) throw new McpOperationError("invalid_params", created.error);
        return {
          data: {
            summary: `Created the project ${created.name}.`,
            project: {
              id: created.id,
              name: created.name,
              slug: created.slug,
              organizationId: created.organizationId,
            },
          },
          hint: `Call onboarding_status with projectId ${created.id} for its steps. For the first trace, run \`${CONNECT_COMMAND}\` in the agent's folder: it gets the project's key.`,
        };
      },
    }),
    defineOperation({
      id: "onboarding_status",
      domain: "onboarding",
      title: "Read a project's onboarding steps",
      description:
        "The project's onboarding steps in order (GitHub, traces, dashboards, alert, scorer, then the ones for later), each done, running, todo or skipped, and the next one. A step a person must do returns personStep and consoleUrl; a step for you returns its tools or its command. card: the setup card that the person has in front on the Overview, with its place in the count, or null.",
      keywords: ["onboarding", "next step", "progress"],
      scope: "project",
      mutates: false,
      contentAccess: "none",
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        return { data: await flowResult(deps, ctx), hint: STATUS_HINT };
      },
    }),
    defineOperation({
      id: "onboarding_skip_step",
      domain: "onboarding",
      title: "Skip an onboarding step",
      description:
        "Changes the onboarding: marks a step of the project skipped, when the person does not want it, or (skipped false) brings it back. A step done later reads as done anyway. The name step cannot be skipped.",
      keywords: ["onboarding", "skip step", "not now"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        step: z
          .enum(["name", ...skippableSteps(composition.onboardingPlan)])
          .describe("The step, as onboarding_status names it."),
        skipped: z.boolean().optional().describe("False brings the step back. Default true."),
      }),
      async execute(ctx, params) {
        const result = await deps.skip(ctx.projectId, params.step, params.skipped ?? true);
        if (!result.ok) throw invalidParams(result.error);
        return { data: { flow: await flowResult(deps, ctx) }, hint: STATUS_HINT };
      },
    }),
  ];
}
