import { Badge } from "@ratel/design-system/badge";
import { Section } from "@ratel/design-system/section";
import Link from "next/link";
import { mcpServerHref } from "@/lib/views/evals/paths";
import type { listServers } from "@/lib/views/mcp-evals/service";

/** The MCP servers of the linked repositories, on the Evals page. No server: nothing. */
export function ServersList({
  projectId,
  servers,
}: {
  projectId: string;
  servers: Awaited<ReturnType<typeof listServers>>;
}) {
  if (servers.length === 0) return null;
  return (
    <Section
      title="MCP servers"
      description="The servers in the code of your linked repositories. Open one to test its tools."
    >
      <ul className="divide-y divide-line rounded-lg border border-line bg-raised">
        {servers.map((server) => (
          <li key={server.serverId} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
            <Link
              href={mcpServerHref(projectId, server.serverId)}
              className="text-ui font-medium text-fg hover:underline"
            >
              {server.name}
            </Link>
            <span className="min-w-0 truncate text-xs text-fg-subtle">
              {server.repository} · {server.entryPoint}
            </span>
            {server.problem ? (
              <Badge tone="warning">
                {server.problem.reason === "no_dockerfile" ? "No Dockerfile" : "Cannot run"}
              </Badge>
            ) : null}
          </li>
        ))}
      </ul>
    </Section>
  );
}
