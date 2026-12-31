import type { HostPermit, HostView } from "./domain/hosts";
import { hostStates } from "./domain/hosts";
import { closedNames, type HostDns, readAliases } from "./egress";

/** The time that a view waits for all of its DNS answers. */
const ALIAS_LIMIT_MS = 2_000;

/**
 * The hosts of a profile as the page of the server and the MCP operations show them, by the rules
 * of a run (`egress.ts`). A host has the state `open` only when its aliases were read, or when no
 * production name is closed. With no DNS (null) they are left for later: `checking`. An answer that
 * is lost or late makes a host `unchecked`, and holds back no other one.
 *
 * `production` null: the traces were not read, so each host is refused.
 */
export async function hostViews(
  asked: readonly string[],
  production: ReadonlySet<string> | null,
  permits: readonly HostPermit[],
  dns: HostDns | null,
  limitMs = ALIAS_LIMIT_MS,
): Promise<HostView[]> {
  const states = hostStates(asked, production ?? new Set(asked), permits);
  const closed = closedNames(production ?? new Set(), permits);
  const open = states.filter(({ state }) => state === "open").map(({ host }) => host);
  const waits = closed.length > 0 ? open : [];
  const read = dns ? await readAliases(waits, closed, dns, limitMs) : null;
  const unread = { state: read ? "unchecked" : "checking", message: null } as const;
  return states.map(({ host, state, permit }) => ({
    host,
    permit: permit ? { by: permit.by, at: permit.at.toISOString() } : null,
    ...(waits.includes(host) ? (read?.get(host) ?? unread) : { state, message: null }),
  }));
}
