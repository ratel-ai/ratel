import { Suspense } from "react";
import { EntityListSkeleton } from "@/components/console/agents/AgentsSkeletons";
import { AgentsPageContent, type AgentsPageProps } from "../agents/list";
export const metadata = { title: "Workflows" };
export default function Page(props: AgentsPageProps) {
  return (
    <Suspense fallback={<EntityListSkeleton title={metadata.title} />}>
      <AgentsPageContent {...props} workflows={true} />
    </Suspense>
  );
}
