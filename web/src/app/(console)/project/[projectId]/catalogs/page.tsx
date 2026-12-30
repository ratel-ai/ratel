import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import {
  CatalogHomeActions,
  CatalogHomeBody,
  catalogHomeDescription,
  readAgentConfig,
} from "@/components/console/catalog/CatalogPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { readCatalogScope } from "./reads";

export const metadata = { title: "Catalog" };

type CatalogsPageProps = { params: Promise<{ projectId: string }> };

/**
 * `/catalogs`: the tree of every tool and skill, the picked one beside it.
 *
 * Synchronous: the header draws at once; its line and its action wait on whether the project has
 * Prompts and Models, each in a small Suspense, and the tree in its own.
 */
export default function CatalogsPage({ params }: CatalogsPageProps) {
  return (
    // The explorer fills the screen under the header, and each pane scrolls on its own.
    <Page className="lg:h-[calc(100dvh-var(--support-bar,0px))]">
      <ConsoleHeader
        title="Context"
        description={
          <Suspense fallback={<TextPlaceholder className="w-96" />}>
            {params.then(({ projectId }) => (
              <HomeDescription projectId={projectId} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-28" />}>
            {params.then(({ projectId }) => (
              <HomeActions projectId={projectId} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<CatalogSkeleton page="home" />}>
        {params.then(({ projectId }) => (
          <HomeBody projectId={projectId} />
        ))}
      </Suspense>
    </Page>
  );
}

async function HomeDescription({ projectId }: { projectId: string }) {
  const scope = await readCatalogScope(projectId);
  const agentConfig = scope ? await readAgentConfig(scope.project.id) : null;
  return catalogHomeDescription(agentConfig !== null);
}

async function HomeActions({ projectId }: { projectId: string }) {
  const scope = await readCatalogScope(projectId);
  if (!scope) return null;
  const agentConfig = await readAgentConfig(scope.project.id);
  return <CatalogHomeActions projectId={scope.project.id} agentConfig={agentConfig !== null} />;
}

async function HomeBody({ projectId }: { projectId: string }) {
  const scope = await readCatalogScope(projectId);
  if (!scope)
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          The catalog becomes available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  return <CatalogHomeBody project={scope.project} organization={scope.organization} />;
}
