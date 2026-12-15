import {
  Bot,
  Box,
  Laptop,
  ListChecks,
  type LucideIcon,
  Plug,
  Sparkle,
  Workflow,
} from "lucide-react";
import type { TopologyNodeKind } from "@/lib/views/project-entities/topology";

/** Each kind of system: its icon on the tile and the card, and its name in the legend. */
export const KINDS: Readonly<Record<TopologyNodeKind, { icon: LucideIcon; label: string }>> = {
  agent: { icon: Bot, label: "Agent" },
  workflow: { icon: Workflow, label: "Workflow" },
  task: { icon: ListChecks, label: "Task" },
  mcp: { icon: Plug, label: "MCP server" },
  llm: { icon: Sparkle, label: "LLM provider" },
  client: { icon: Laptop, label: "MCP client" },
  project: { icon: Box, label: "Project" },
};

/** The kinds the legend lists, in its order. */
export const LEGEND_KINDS: readonly TopologyNodeKind[] = [
  "agent",
  "workflow",
  "task",
  "mcp",
  "llm",
  "client",
];
