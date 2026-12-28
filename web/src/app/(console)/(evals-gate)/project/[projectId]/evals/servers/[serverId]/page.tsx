import { Suspense } from "react";
import { EvalSkeleton } from "@/components/console/evals/EvalsSkeletons";
import { serverPage } from "../../../evals-pages";

export const metadata = { title: "MCP server evals" };

type ServerPageProps = {
  params: Promise<{ projectId: string; serverId: string }>;
};

/**
 * One MCP server of the code: its evals, its image and tools, its network and its secrets.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function ServerPage(props: ServerPageProps) {
  return (
    <Suspense fallback={<EvalSkeleton />}>
      <ServerPageContent {...props} />
    </Suspense>
  );
}

async function ServerPageContent({ params }: ServerPageProps) {
  const { projectId, serverId } = await params;
  return serverPage(projectId, serverId);
}
