import { TabNav } from "@ratel/design-system/tabs";
import { projectRoot } from "@/lib/console/navigation";

export function ToolsSkillsTabs({ projectId }: { projectId: string }) {
  const root = projectRoot(projectId);
  return (
    <TabNav
      label="Tools & Skills"
      tabs={[
        { label: "Tools", href: `${root}/catalogs/tools` },
        { label: "Skills", href: `${root}/catalogs/skills` },
        { label: "Adaptive Ranking", href: `${root}/improvement/adaptive-ranking` },
      ]}
    />
  );
}
