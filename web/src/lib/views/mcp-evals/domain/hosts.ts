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
