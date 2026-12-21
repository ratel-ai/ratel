import { ProjectTabs } from "@/components/console/shell/ProjectTabs";
import { AGENT_SECTIONS, type AgentSection } from "@/lib/agents/sections";

const TABS = AGENT_SECTIONS.map((section) => ({
  label: section.label,
  path: section.path ? `/agent/${section.path}` : "/agent",
  exact: section.path === "",
}));

/**
 * The Agent sections' tabs in a page header, drawn before any read: the links come from the
 * address the shell has (`ProjectTabs`).
 */
export function AgentSectionTabs({ section }: { section: AgentSection["id"] }) {
  return (
    <ProjectTabs
      label="Agent sections"
      tabs={TABS}
      active={AGENT_SECTIONS.findIndex(({ id }) => id === section)}
    />
  );
}
