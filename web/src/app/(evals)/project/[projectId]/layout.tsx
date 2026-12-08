import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import ConsoleLayout from "@/app/(console)/layout";
import ProjectLayout from "@/app/(console)/project/[projectId]/layout";
import { FeatureOff } from "@/components/console/shell/FeatureOff";
import { showsTurnOnState } from "@/lib/platform/experimental-features";
import { evalsEnabledForProject } from "@/lib/views/evals/gate";

/**
 * The pages of evals: the console behind the flag. They are not in the `(console)` group: the
 * console layout streams its shell at once, and a status cannot change after that. Here the flag
 * is read above the shell, so with the flag off a page answers 404, or, in the open-source
 * edition, says what to set (`FeatureOff`).
 */
export default async function GatedProjectLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  if (!(await evalsEnabledForProject(projectId))) {
    if (!showsTurnOnState("evals")) notFound();
    return (
      <ConsoleLayout>
        <ProjectLayout params={params}>
          <FeatureOff flag="evals" title="Evals" />
        </ProjectLayout>
      </ConsoleLayout>
    );
  }
  return (
    <ConsoleLayout>
      <ProjectLayout params={params}>{children}</ProjectLayout>
    </ConsoleLayout>
  );
}
