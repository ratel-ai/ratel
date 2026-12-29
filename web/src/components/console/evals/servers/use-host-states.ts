import { useEffect, useState } from "react";
import type { HostView } from "@/lib/views/mcp-evals/domain/hosts";
import { setupOf } from "@/lib/views/mcp-evals/domain/setup";
import type { ServerEvalView } from "@/lib/views/mcp-evals/service";
import { evalsApi, send } from "../request";

/**
 * The server with the aliases of its hosts. They come after the page, because DNS can be slow. The
 * step of the setup follows them: a host that stops a run is a thing to correct before the next one.
 * With no answer the hosts are `unchecked`, never `open`.
 */
export function useHostStates(projectId: string, server: ServerEvalView): ServerEvalView {
  const { serverId } = server;
  const asked = JSON.stringify(server.hosts);
  const waits = server.hosts.some(({ state }) => state === "checking");
  const [read, setRead] = useState<{ asked: string; hosts: HostView[] } | null>(null);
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
  if (!waits || read?.asked !== asked) return server;
  const hosts = server.hosts.map((one) =>
    one.state === "checking"
      ? (read.hosts.find(({ host }) => host === one.host) ?? {
          ...one,
          state: "unchecked" as const,
        })
      : one,
  );
  return { ...server, hosts, setup: setupOf({ ...server, hosts }) };
}
