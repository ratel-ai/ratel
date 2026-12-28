import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { EvalSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { evalsCrumbs } from "@/lib/console/crumbs";
import {
  ServerBody,
  ServerDescription,
  ServerHeaderActions,
  ServerName,
} from "../../../evals-pages";

export const metadata = { title: "MCP server evals" };

type ServerPageProps = {
  params: Promise<{ projectId: string; serverId: string }>;
};

/**
 * One MCP server of the code: its evals, its image and tools, its network and its secrets.
 *
 * Synchronous: the header (the crumb to Evals at once, the server's name, its description and its
 * action each in a small Suspense) and the body in its own, so a click shows the header before
 * any read.
 */
export default function ServerPage({ params }: ServerPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={evalsCrumbs()}
        title={
          <Suspense fallback={<TextPlaceholder className="w-56" />}>
            {params.then((ids) => (
              <ServerName {...ids} />
            ))}
          </Suspense>
        }
        description={
          <Suspense fallback={<TextPlaceholder className="w-72" />}>
            {params.then((ids) => (
              <ServerDescription {...ids} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-24" />}>
            {params.then((ids) => (
              <ServerHeaderActions {...ids} />
            ))}
          </Suspense>
        }
      />
      <PageBody>
        <Suspense fallback={<EvalSkeleton />}>
          {params.then((ids) => (
            <ServerBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
