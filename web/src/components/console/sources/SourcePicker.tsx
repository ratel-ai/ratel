"use client";

import { Select, type SelectOption } from "@ratel/design-system/select";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { parseSourceParam, SOURCE_PARAM, sourceParamOf } from "@/lib/views/sources/param";
import type { ProjectSources } from "@/lib/views/sources/queries";

const ALL = "all";

/**
 * The source picker of Health, Tasks and Intents (FCI-85): the whole project, or one agent or MCP
 * server of it. The choice is the page's `?source=` parameter, so it survives a reload, and the
 * sidebar carries it to the other two pages.
 */
export function SourcePicker({
  sources,
  className,
}: {
  sources: ProjectSources;
  className?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const current = sourceParamOf(parseSourceParam(params.get(SOURCE_PARAM)));
  if (sources.agents.length + sources.mcpServers.length === 0 && current === null) return null;
  const options = sourceOptions(sources, current);
  return (
    <Select
      aria-label="Source"
      options={options}
      value={current ?? ALL}
      onValueChange={(value) => {
        const next = new URLSearchParams(params.toString());
        if (value === ALL) next.delete(SOURCE_PARAM);
        else next.set(SOURCE_PARAM, value);
        const query = next.toString();
        router.push(query ? `${pathname}?${query}` : pathname, { scroll: false });
      }}
      className={className ?? "w-56"}
    />
  );
}

/** Every agent and MCP server, grouped, and the chosen one even when no recent turn names it. */
function sourceOptions(sources: ProjectSources, current: string | null): SelectOption[] {
  const options: SelectOption[] = [
    { value: ALL, label: "All sources" },
    ...sources.agents.map((agent) => ({
      value: sourceParamOf({ agentKey: agent.key }) ?? ALL,
      label: agent.key,
      group: "Agents",
    })),
    ...sources.mcpServers.map((server) => ({
      value: sourceParamOf({ mcpServer: server.key }) ?? ALL,
      label: server.key,
      group: "MCP servers",
    })),
  ];
  if (current !== null && !options.some((option) => option.value === current)) {
    const picked = parseSourceParam(current);
    options.push({
      value: current,
      label: picked?.agentKey ?? picked?.mcpServer ?? current,
      group: picked?.agentKey !== undefined ? "Agents" : "MCP servers",
      detail: "no recent runs",
    });
  }
  return options;
}
