import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import {
  SANDBOXES_DESCRIPTION,
  SandboxesListSkeleton,
} from "@/components/console/sandboxes/SandboxesSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { SandboxesActions, SandboxesBody } from "./sandbox-pages";

export const metadata = { title: "Sandboxes" };

type SandboxesPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * The sandboxes of the project, the "New sandbox" dialog and the project secrets.
 *
 * Synchronous: the page draws its header, "New sandbox" in a small Suspense, then the body in its
 * own, so a click shows the header before any read.
 */
export default function SandboxesPage({ params }: SandboxesPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="Sandboxes"
        description={SANDBOXES_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-32" />}>
            {params.then(({ projectId }) => (
              <SandboxesActions projectId={projectId} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<SandboxesListSkeleton />}>
          {params.then(({ projectId }) => (
            <SandboxesBody projectId={projectId} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}
