import { Section } from "@ratel/design-system/section";
import type { ProjectScope } from "@/lib/console/scope/project-scope";
import {
  loadProfileOverride,
  resolvedProfileFor,
} from "@/lib/readings/trace-signals/profile-store";
import { ProjectProfileForm } from "./ProjectProfileForm";

/**
 * Settings > General > Project kind (RTL-410): what the data says this project
 * is, and the kind an admin sets over it. Hidden when the profile is unreadable.
 */
export async function ProjectProfileSection({
  scope: { project, organization, role },
}: {
  scope: Pick<ProjectScope, "project" | "organization" | "role">;
}) {
  const profile = await resolvedProfileFor(project.id, organization.id);
  if (!profile) return null;
  const override = await loadProfileOverride(project.id);
  return (
    <Section title="Project kind">
      <ProjectProfileForm
        projectId={project.id}
        profile={profile}
        initial={override ?? { watch: null, content: null }}
        canChange={role === "admin"}
      />
    </Section>
  );
}
