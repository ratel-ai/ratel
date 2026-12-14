import { redirect } from "next/navigation";
import { Suspense } from "react";
import { FixesSkeleton } from "@/components/console/fixes/FixesSkeleton";
import { projectRoot } from "@/lib/console/navigation";

type Props = { params: Promise<{ projectId: string }> };
export default function QualityRedirect(props: Props) {
  return (
    <Suspense fallback={<FixesSkeleton />}>
      <Destination {...props} />
    </Suspense>
  );
}
async function Destination({ params }: Props) {
  return redirect(`${projectRoot((await params).projectId)}/improvement/fixes`);
}
