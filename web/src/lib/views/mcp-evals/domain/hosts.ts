/**
 * Which hosts a server under test may call. A host is open when a person put it on the profile and
 * the production traces do not show it, or when a person permitted that one host. The parts of a
 * name do not count: a permission for `example.com` opens no other name.
 */
export type HostState = {
  host: string;
  state: "open" | "refused";
  /** The permission of a person for a host of production. */
  permit: { by: string; at: Date } | null;
};

/** A host of a profile as a person and an agent see it (`host-views.ts`). */
export type HostView = {
  host: string;
  /**
   * `alias`: of a production host that nobody permitted. `unclear`: its aliases have no end.
   * `checking`: the aliases are read apart. `unchecked`: there was no answer in time, and the next
   * run asks again.
   */
  state: HostState["state"] | "alias" | "unclear" | "checking" | "unchecked";
  permit: { by: string; at: string } | null;
  /** Why its aliases stop a run, in the words of that run. */
  message: string | null;
};

/** Whether no run starts with this host on the profile. */
export function stopsRun({ state }: Pick<HostView, "state">): boolean {
  return state === "refused" || state === "alias" || state === "unclear";
}

/**
 * The hosts of the page with an answer about their aliases, which comes later. While a new answer
 * is `pending`, a host that stopped a run stays so. A host with no present answer is never `open`.
 */
export function withAliases(
  shown: readonly HostView[],
  { hosts: read, pending }: { hosts: readonly HostView[]; pending: boolean },
): HostView[] {
  return shown.map((one) => {
    if (one.state !== "checking") return one;
    const known = read.find(({ host }) => host === one.host);
    if (known && (!pending || stopsRun(known))) {
      return { ...one, state: known.state, message: known.message };
    }
    return pending ? one : { ...one, state: "unchecked" };
  });
}

export type HostPermit = { host: string; by: string; at: Date };

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

export function hostStates(
  asked: readonly string[],
  production: ReadonlySet<string>,
  permits: readonly HostPermit[],
): HostState[] {
  return asked.map((host) => {
    const permit = permits.find((one) => one.host === host);
    const open = !production.has(host) || permit !== undefined;
    return {
      host,
      state: open ? "open" : "refused",
      permit: permit ? { by: permit.by, at: permit.at } : null,
    };
  });
}

/** The production hosts that nobody permitted: the server reaches none of them, by any name. */
export function refusedHosts(
  production: ReadonlySet<string>,
  permits: readonly HostPermit[],
): string[] {
  const permitted = new Set(permits.map(({ host }) => host));
  return [...production].filter((host) => !permitted.has(host));
}

/**
 * The host of an attribute value of a span: a URL, `host:port`, `[ipv6]:port` or a name. In one
 * form: lower case, no port, no dot at the end. Null when the text names no host.
 */
export function hostOf(value: string): string | null {
  const text = value.trim();
  if (!text || text.length > 2_048) return null;
  const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  const url = isUrl ? text : `http://${text}`;
  if (!URL.canParse(url)) return null;
  // A scheme that is not special keeps the case and no default port: read it as http.
  const { hostname } = new URL(url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "http://"));
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  return host === "" ? null : host;
}

export function isIpv4(host: string): boolean {
  return IPV4.test(host);
}
