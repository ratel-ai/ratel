import { useEffect, useState } from "react";
import { type HostView, withAliases } from "@/lib/views/mcp-evals/domain/hosts";
import type { ServerEvalView } from "@/lib/views/mcp-evals/service";
import { evalsApi, send } from "../request";

/**
 * The hosts of the server with their aliases. The aliases come after the page, because DNS can be
 * slow. They change only the hosts: a late answer never moves the steps of the setup, so it takes
 * away no form that a person works in.
 */
export function useHostStates(
  projectId: string,
  { serverId, hosts }: Pick<ServerEvalView, "serverId" | "hosts">,
): HostView[] {
  const asked = JSON.stringify(hosts);
  const waits = hosts.some(({ state }) => state === "checking");
  const [read, setRead] = useState<{ asked: string | null; hosts: HostView[] }>({
    asked: null,
    hosts: [],
  });
  useEffect(() => {
    if (!waits) return;
    let current = true;
    const url = `${evalsApi(projectId)}/servers/${serverId}/hosts`;
    send<{ hosts: HostView[] }>("GET", url).then((answer) => {
      if (current) setRead({ asked, hosts: answer.ok ? answer.data.hosts : [] });
    });
    return () => {
      current = false;
    };
  }, [projectId, serverId, asked, waits]);
  return withAliases(hosts, { hosts: read.hosts, pending: read.asked !== asked });
}
