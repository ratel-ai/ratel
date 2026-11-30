import { agentHref } from "./paths";

/**
 * The sections of a project's Agent tab, in order. One list: a later section (settings) is
 * added here, and the tab shows each one.
 */
export const AGENT_SECTIONS = [
  { id: "chat", label: "Chat", path: "" },
  { id: "routines", label: "Routines", path: "routines" },
  { id: "memory", label: "Memory", path: "memory" },
  { id: "usage", label: "Usage", path: "usage" },
] as const;

export type AgentSection = (typeof AGENT_SECTIONS)[number];

/** Each section's link in the tab. */
export function agentSectionLinks(projectId: string) {
  return AGENT_SECTIONS.map((section) => ({
    id: section.id,
    label: section.label,
    href: section.path ? `${agentHref(projectId)}/${section.path}` : agentHref(projectId),
    exact: section.path === "",
  }));
}
