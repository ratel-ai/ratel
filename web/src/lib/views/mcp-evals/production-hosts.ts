import type { ClickHouseClient } from "@clickhouse/client";
import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { hostOf } from "./domain/hosts";

/**
 * The hosts that the production traces of an MCP server show: each host that a span of the server,
 * or a span of a trace with the server, names. All of them count, also the ones that another
 * service of the trace called: a person permits a host that is safe. Ratel does not know which
 * traces are of a server with no link, so for that server each trace of the project counts.
 */
export type ProductionHosts = ReadonlySet<string>;

/** The attributes that name a host or an address, as the semantic conventions have had them. */
export const HOST_KEYS = [
  "server.address",
  "url.full",
  "http.url",
  "http.host",
  "url.domain",
  "net.peer.name",
  "net.host.name",
  "peer.address",
  "network.peer.address",
  "net.peer.ip",
  "net.sock.peer.name",
  "net.sock.peer.addr",
  "http.server_name",
  "http.request.header.host",
  "db.connection_string",
] as const;
export const HOST_WINDOW_DAYS = 90;
/** More values than this: the read is not whole, so the caller must not trust it. */
const MAX_VALUES = 20_000;

export class TooManyHosts extends Error {
  constructor() {
    super("the traces of the server name more hosts than one read takes");
    this.name = "TooManyHosts";
  }
}

export async function chProductionHosts(
  client: ClickHouseClient,
  projectId: string,
  serverKey: string | null,
  since: Date,
): Promise<ProductionHosts> {
  const ofServer =
    serverKey === null
      ? ch``
      : ch`AND (service_name = ${serverKey}
          OR trace_id IN (SELECT trace_id FROM spans
            WHERE project_id = ${projectId} AND started_at >= ${since} AND mcp_server = ${serverKey}))`;
  // The host part of a URL only: a path or a query can hold text of a person.
  const rows = await chRows<{ value: string }>(
    client,
    ch`SELECT DISTINCT extract(trimBoth(arrayJoin(arrayFilter(one -> one != '',
          arrayMap(key -> attributes[key], ${[...HOST_KEYS]})))),
          '^(?:[A-Za-z][A-Za-z0-9+.-]*://)?(?:[^/?#@]*@)?([^/?#]+)') AS value
      FROM spans FINAL
      WHERE project_id = ${projectId} AND started_at >= ${since}
        ${ofServer}
      LIMIT ${raw(String(MAX_VALUES + 1))}`,
  );
  if (rows.length > MAX_VALUES) throw new TooManyHosts();
  return new Set(rows.flatMap(({ value }) => hostOf(value) ?? []));
}

/** The hosts of the production traces of a server, in the last {@link HOST_WINDOW_DAYS} days. */
export async function productionHosts(
  projectId: string,
  serverKey: string | null,
  now: Date,
): Promise<ProductionHosts> {
  const since = new Date(now.getTime() - HOST_WINDOW_DAYS * 24 * 60 * 60_000);
  return chProductionHosts(await telemetryReadClient(), projectId, serverKey, since);
}
