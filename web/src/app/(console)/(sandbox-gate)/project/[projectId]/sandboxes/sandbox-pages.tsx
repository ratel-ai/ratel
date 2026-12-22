import { notFound, redirect } from "next/navigation";
import { cache, type ReactNode } from "react";
import { NewSandboxDialog } from "@/components/console/sandboxes/NewSandboxDialog";
import {
  type PendingRow,
  type SandboxCreateEntry,
  SandboxesList,
} from "@/components/console/sandboxes/SandboxesList";
import { type SandboxGitHub, SandboxView } from "@/components/console/sandboxes/SandboxView";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { FeatureOffNotice } from "@/components/console/shell/FeatureOff";
import { getConfig } from "@/config";
import { buildPageHref, wizardHref } from "@/lib/console/sandboxes/create-wizard";
import { sandboxCreateEntry, sandboxEntryWords } from "@/lib/console/sandboxes/entry-words";
import { getProjectScope } from "@/lib/console/scope/project-scope";
import { withFeatureSpan } from "@/lib/contracts/feature-spans";
import { getDb } from "@/lib/platform/db/client";
import { dbConfigured } from "@/lib/platform/db/request";
import { showsTurnOnState } from "@/lib/platform/experimental-features";
import { publicBaseUrl } from "@/lib/platform/public-url";
import { sealedSecretsKey } from "@/lib/platform/sealed-secrets";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { evalsEnabledForProject } from "@/lib/views/evals/gate";
import {
  installLink,
  listCodeAgents,
  listPendingSandboxBuilds,
  listProjectRepositories,
  listPullRequestChecks,
  listSandboxBuilds,
  repositoryLinkDeps,
  simulatedOffer,
} from "@/lib/views/repositories";
import { createDrizzleRunStore } from "@/lib/views/sandboxes/adapters/drizzle-run-store";
import { createDrizzleSandboxIndex } from "@/lib/views/sandboxes/adapters/drizzle-sandbox-index";
import { createDrizzleSecretStore } from "@/lib/views/sandboxes/adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "@/lib/views/sandboxes/adapters/drizzle-version-store";
import {
  sandboxProviderConfigured,
  sandboxProviderKind,
} from "@/lib/views/sandboxes/adapters/provider-from-env";
import { sandboxesEnabledForProject } from "@/lib/views/sandboxes/gate";
import {
  configurationProblems,
  loadSandboxDetail,
  loadSandboxList,
} from "@/lib/views/sandboxes/page-model";
import type { SandboxSection } from "@/lib/views/sandboxes/paths";
import { sandboxProviderChoices } from "@/lib/views/sandboxes/provider-choices";
import type { PlaygroundPreset } from "@/lib/views/sandboxes/run-form";

/**
 * The server side of the Sandboxes pages (the `evals` flag). Next renders a page next to its
 * layout, so each page reads the flag again before it loads data: with the flag off it answers 404
 * and loads nothing (decision `flag-off-page-status`). The pages draw their header themselves (a
 * sandbox's layout for its sections); without the flag or a database the body says so.
 */

/** The Sandboxes list, once per request: its header's "New sandbox" and its body both read it. */
const readSandboxList = cache(async (projectId: string) => {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context;
  const { project, canEdit, db, server } = context;
  const offer = await simulatedOffer(project.id);
  const [create, pending] = await Promise.all([
    createEntry(project.id, context.userId),
    pendingRows(project.id),
  ]);
  const model = await withFeatureSpan(
    "sandboxes",
    "load_list",
    () =>
      loadSandboxList(project.id, canEdit, {
        ...server,
        index: createDrizzleSandboxIndex(db),
        secrets: createDrizzleSecretStore(db),
      }),
    { attributes: { "project.id": project.id } },
  );
  return { project, model, create, pending, words: sandboxEntryWords(offer !== "none") };
});

/** "New sandbox", in the list's header. */
export async function SandboxesActions({ projectId }: { projectId: string }) {
  const read = await readSandboxList(projectId);
  if ("unavailable" in read) return null;
  return (
    <NewSandboxDialog
      projectId={read.model.projectId}
      projectName={read.project.name}
      ratelUrl={publicBaseUrl()}
      create={read.create}
      words={read.words}
    />
  );
}

export async function SandboxesBody({ projectId }: { projectId: string }) {
  const read = await readSandboxList(projectId);
  if ("unavailable" in read) return read.unavailable;
  return (
    <SandboxesList
      model={read.model}
      projectName={read.project.name}
      ratelUrl={publicBaseUrl()}
      now={new Date().toISOString()}
      create={read.create}
      pending={read.pending}
      words={read.words}
    />
  );
}

/**
 * One section of one sandbox, the body under the header its layout draws. A name with no version
 * answers 404. `versionId`: the version that Configuration shows. `preset`: the version and the
 * params that the Playground starts with.
 */
export async function SandboxSectionBody({
  projectId,
  name,
  section,
  versionId = null,
  preset = null,
}: {
  projectId: string;
  name: string;
  section: SandboxSection;
  versionId?: string | null;
  preset?: PlaygroundPreset | null;
}) {
  const context = await pageContext(projectId);
  if ("unavailable" in context) return context.unavailable;
  const { project, canEdit, canSaveCases, db, server } = context;
  const model = await withFeatureSpan(
    "sandboxes",
    "load_sandbox",
    () =>
      loadSandboxDetail(project.id, decodeURIComponent(name), canEdit, {
        ...server,
        versions: createDrizzleVersionStore(db),
        secrets: createDrizzleSecretStore(db),
        runs: createDrizzleRunStore(db),
      }),
    { attributes: { "project.id": project.id } },
  );
  if (!model) notFound();
  const github = await sandboxGitHub(
    project.id,
    model.name,
    model.versions.map((version) => version.id),
    !canEdit,
  );
  return (
    <SandboxView
      github={github}
      model={model}
      section={section}
      configurationVersionId={versionId}
      preset={preset}
      canSaveCases={canSaveCases}
      now={new Date().toISOString()}
    />
  );
}

/** The newest checks read per linked repository, before the sandbox's own are kept. */
const CHECKS_READ = 20;

/**
 * The pull request checks that ran on this sandbox's versions, and the simulated code agent whose
 * active version is this sandbox, with its build.
 */
async function sandboxGitHub(
  projectId: string,
  name: string,
  versionIds: readonly string[],
  restricted: boolean,
): Promise<SandboxGitHub> {
  const [repositories, simulated, codeAgents] = await Promise.all([
    listProjectRepositories(projectId, repositoryLinkDeps()),
    listSandboxBuilds(projectId),
    listCodeAgents(projectId),
  ]);
  const build = simulated.find((agent) => agent.active?.sandboxName === name) ?? null;
  const ownRepository = build
    ? codeAgents.agents.find((agent) => agent.id === build.codeAgentId)?.repositoryId
    : undefined;
  const versions = new Set(versionIds);
  const checks = (
    await Promise.all(
      repositories.linked.map(({ repositoryId }) =>
        listPullRequestChecks(projectId, { repositoryId, limit: CHECKS_READ }),
      ),
    )
  )
    .flat()
    .filter(
      (check) =>
        check.repositoryId === ownRepository ||
        (check.beforeVersionId !== null && versions.has(check.beforeVersionId)) ||
        (check.afterVersionId !== null && versions.has(check.afterVersionId)),
    );
  const shown = new Set([...checks.map((check) => check.repositoryId), ownRepository]);
  return {
    repositories: repositories.linked.filter((repository) => shown.has(repository.repositoryId)),
    checks,
    build,
    restricted,
  };
}

/** The simulated agents in creation, as rows that open their build page. With a builder only. */
async function pendingRows(projectId: string): Promise<PendingRow[]> {
  const builds = await listPendingSandboxBuilds(projectId);
  return builds.map((build) => ({
    buildId: build.buildId,
    name: build.name,
    repository: build.repository,
    state: build.state,
    startedAt: build.startedAt,
    href: buildPageHref(projectId, build.buildId),
  }));
}

/**
 * The `Connect a GitHub repository` option of `New sandbox`: the wizard at
 * its Repository step, which connects GitHub first when no account is connected.
 */
async function createEntry(projectId: string, userId: string): Promise<SandboxCreateEntry> {
  const repositories = await listProjectRepositories(projectId, repositoryLinkDeps());
  const href = wizardHref(projectId, "repository");
  return sandboxCreateEntry({
    connected: repositories.installations.length > 0 || repositories.linked.length > 0,
    installUrl: await installLink({ projectId, userId, returnTo: href }),
    wizardHref: href,
  });
}

/** Without the flag or a database: the notice the body shows in place of the page. */
type Unavailable = { unavailable: ReactNode };

/**
 * The flag, the database, the session and the project, once per request. Without the flag or a
 * database, the notice the body shows in their place.
 */
const pageContext = cache(
  async (projectId: string): Promise<Unavailable | Awaited<ReturnType<typeof projectContext>>> => {
    if (!(await sandboxesEnabledForProject(projectId))) {
      if (!showsTurnOnState("evals")) notFound();
      return { unavailable: <FeatureOffNotice flag="evals" /> };
    }
    if (!(await dbConfigured())) {
      return {
        unavailable: (
          <DatabaseUnavailableNotice>
            Sandboxes become available once setup finishes.
          </DatabaseUnavailableNotice>
        ),
      };
    }
    return projectContext(projectId);
  },
);

/** The session, the project and what the reader may do there. */
async function projectContext(projectId: string) {
  const session = await getSessionContext();
  if (!session) redirect("/");
  const { project, role } = await getProjectScope(projectId);
  const restricted = await isRestrictedBySupportSession();
  // "Save as eval case" writes an eval case: it needs the evals flag and a write.
  const canSaveCases = !restricted && (await evalsEnabledForProject(project.id));
  const server = {
    configured: () => sandboxProviderConfigured(),
    problems: () =>
      configurationProblems(
        sandboxProviderKind(getConfig(), process.env.NODE_ENV),
        sealedSecretsKey(),
      ),
    choices: () => sandboxProviderChoices(getConfig().app.composition),
  };
  return {
    project,
    userId: session.user.id,
    canEdit: role === "admin" && !restricted,
    canSaveCases,
    db: getDb(),
    server,
  };
}
