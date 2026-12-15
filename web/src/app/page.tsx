import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { EmptyState } from "@ratel/design-system/states";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ConsoleFrame } from "@/components/console/shell/ConsoleFrame";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { composition } from "@/lib/composition";
import { entryHref, projectRoot } from "@/lib/console/navigation";
import { LAST_PROJECT_COOKIE } from "@/lib/console/scope/cookie";
import { resolveLastProjectId } from "@/lib/console/scope/landing";
import { getConsoleScope } from "@/lib/console/shell-data";
import { dbConfigured } from "@/lib/platform/db/request";
import { getSessionContext } from "@/lib/platform/session";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * The console entry: the project the reader was last in (the same resolution as `/project/_`:
 * the cookie when it names a live project, else the first project), else onboarding. An edition
 * may replace it. Outside the console layout, as upstream's `/`: its redirects answer before any
 * byte is sent, never from inside the shell skeleton's Suspense boundary, so they stay HTTP
 * redirects. The states it shows in place of a redirect sit in the console frame.
 */
export default async function HomePage() {
  const RootPage = (await composition.ui?.())?.RootPage;
  if (RootPage) return <RootPage />;
  if (!(await dbConfigured())) {
    return (
      <ConsoleFrame>
        <DatabaseUnavailable title="Ratel">
          Set <code>DATABASE_URL</code> and restart; projects appear here once the database is
          reachable.
        </DatabaseUnavailable>
      </ConsoleFrame>
    );
  }
  // The scope first: an empty organization has no project, so the entry is /onboarding.
  const scope = await getConsoleScope();
  const [cookieStore, context] = await Promise.all([cookies(), getSessionContext()]);
  const lastProjectId = context
    ? await resolveLastProjectId(context.user.id, cookieStore.get(LAST_PROJECT_COOKIE)?.value)
    : null;
  const href = lastProjectId
    ? projectRoot(lastProjectId)
    : entryHref(scope?.projects ?? [], scope?.organizationSlug);
  if (href) redirect(href);
  return (
    <ConsoleFrame>
      <Page>
        <PageHeader title="Ratel" />
        <PageBody>
          <EmptyState
            emblem
            title="No session"
            description="The console could not resolve who is signed in, so it has no organization to show."
          />
        </PageBody>
      </Page>
    </ConsoleFrame>
  );
}
