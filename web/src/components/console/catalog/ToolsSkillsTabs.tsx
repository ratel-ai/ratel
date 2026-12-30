import { TabNav, TabNavSkeleton } from "@ratel/design-system/tabs";
import { ProjectTabs } from "@/components/console/shell/ProjectTabs";
import { projectRoot } from "@/lib/console/navigation";

/** The tabs of Tools & Skills, in order: each page and its skeleton draw the same strip. */
const TABS = [
  { label: "Tools", path: "/catalogs/tools" },
  { label: "Skills", path: "/catalogs/skills" },
  { label: "Adaptive Ranking", path: "/improvement/adaptive-ranking" },
] as const;

export type ToolsSkillsTab = (typeof TABS)[number]["label"];

export function ToolsSkillsTabs({ projectId }: { projectId: string }) {
  const root = projectRoot(projectId);
  return (
    <TabNav
      label="Tools & Skills"
      tabs={TABS.map(({ label, path }) => ({ label, href: `${root}${path}` }))}
    />
  );
}

/**
 * The strip in a page header drawn before any read: links once the shell knows the project,
 * the same labels with `active` selected before that (`ProjectTabs`).
 */
export function ToolsSkillsHeaderTabs({ active }: { active: ToolsSkillsTab }) {
  return (
    <ProjectTabs
      label="Tools & Skills"
      tabs={TABS}
      active={TABS.findIndex(({ label }) => label === active)}
    />
  );
}

/** The same strip while the page loads, its tab marked. */
export function ToolsSkillsTabsSkeleton({ active }: { active: ToolsSkillsTab }) {
  return (
    <TabNavSkeleton
      label="Tools & Skills"
      labels={TABS.map(({ label }) => label)}
      active={TABS.findIndex(({ label }) => label === active)}
    />
  );
}
