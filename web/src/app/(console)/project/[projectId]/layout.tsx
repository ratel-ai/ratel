import { navigation } from "next/cache";
import { cookies } from "next/headers";
import { type ReactNode, Suspense } from "react";
import { RememberProject } from "@/components/console/shell/RememberProject";
import { composition } from "@/lib/composition/ports";
import {
  clientCacheOn,
  privateProjectAccess,
  rememberOnNavigation,
} from "@/lib/console/client-cache";
import { LAST_PROJECT_COOKIE } from "@/lib/console/scope/cookie";
import { closedOrNotFound, findProjectScope } from "@/lib/console/scope/project-scope";
import { lastProjectDiffers, openProject } from "@/lib/console/scope/remember-project";
import { dbConfigured } from "@/lib/platform/db/request";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Fails closed: a project of an organization the reader does not belong to is a 404, never a
 * page (the maintenance page while the workspace is on hold). Any organization they belong to opens, active or not, as upstream. Without a database
 * there is nothing to guard, and each page renders its own no-database state.
 *
 * Once the reader may see the project, the edition remembers it (`SessionPort.rememberProject`;
 * upstream's layout writes `users.last_project_id` here). A layout cannot set a cookie, so when
 * the last-project cookie names another project the layout renders `RememberProject`, whose server
 * action writes it: upstream's proxy does this as it serves the page, with the same
 * only-when-it-changes rule.
 */
export default async function ProjectLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  if (await clientCacheOn({ projectId })) {
    return <ClientCachedProject projectId={projectId}>{children}</ClientCachedProject>;
  }
  if (!(await dbConfigured())) return children;

  const { rememberProject } = composition.session;
  const scope = await openProject(projectId, {
    find: (id) => findProjectScope(id),
    remember: rememberProject ? (id) => rememberProject.call(composition.session, id) : undefined,
  });
  if (!scope) return closedOrNotFound(projectId);
  const remembered = (await cookies()).get(LAST_PROJECT_COOKIE)?.value;
  return (
    <>
      {lastProjectDiffers(remembered, projectId) ? <RememberProject projectId={projectId} /> : null}
      {children}
    </>
  );
}

/**
 * The same check with `clientCache` on: it runs in a private cache, so a prefetch of the project's
 * pages reaches them, and the server checks again on every request it gets. The last project is a
 * write: it waits for the navigation, and only when the cookie names another project.
 */
async function ClientCachedProject({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  const access = await privateProjectAccess(projectId);
  if (access === "no-database") return children;
  if (access === "closed") return closedOrNotFound(projectId);
  const remembered = (await cookies()).get(LAST_PROJECT_COOKIE)?.value;
  return (
    <>
      {lastProjectDiffers(remembered, projectId) ? (
        <Suspense fallback={null}>
          <RememberOnNavigation projectId={projectId} />
        </Suspense>
      ) : null}
      {children}
    </>
  );
}

async function RememberOnNavigation({ projectId }: { projectId: string }) {
  const { rememberProject } = composition.session;
  await rememberOnNavigation(projectId, {
    navigation,
    remember: rememberProject ? (id) => rememberProject.call(composition.session, id) : undefined,
  });
  return <RememberProject projectId={projectId} />;
}
