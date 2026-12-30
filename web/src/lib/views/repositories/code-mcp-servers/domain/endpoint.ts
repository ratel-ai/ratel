/**
 * The path that an HTTP server answers on, from the route file of Next.js that serves it (no I/O).
 * `certain`: one route file is the nearest that uses the server, and its path has no variable.
 */
export type Endpoint = { path: string; file: string; certain: boolean };

/** How far a route file may be from the file that builds the server, in imports. */
const REACH = 6;
const APP_ROUTE = /^(?:.*\/)?app\/(.+)\/route\.[cm]?[jt]sx?$/;
const PAGES_ROUTE = /^(?:.*\/)?pages\/(api\/.+)\.[cm]?[jt]sx?$/;

export function endpointOf(
  entryPoint: string,
  importers: ReadonlyMap<string, readonly string[]>,
): Endpoint | null {
  const seen = new Set([entryPoint]);
  let level = [entryPoint];
  for (let depth = 0; depth <= REACH && level.length > 0; depth++) {
    const routes = level.flatMap((file) => routeOf(file) ?? []);
    if (routes.length > 0) return best(routes);
    const next: string[] = [];
    for (const file of level) {
      for (const importer of importers.get(file) ?? []) {
        if (seen.has(importer)) continue;
        seen.add(importer);
        next.push(importer);
      }
    }
    level = next;
  }
  return null;
}

function best(routes: readonly Endpoint[]): Endpoint {
  const [only, ...more] = routes;
  if (more.length === 0) return only;
  // Several routes use the server: the one that MCP names is the best guess.
  const named = routes.find(({ path }) => /mcp/i.test(path)) ?? only;
  return { ...named, certain: false };
}

function routeOf(file: string): Endpoint | null {
  const route = APP_ROUTE.exec(file)?.[1] ?? PAGES_ROUTE.exec(file)?.[1]?.replace(/\/index$/, "");
  if (route === undefined) return null;
  // A folder in brackets of its own groups files, and is no part of the address.
  const parts = route.split("/").filter((part) => !/^\(.*\)$/.test(part) && !part.startsWith("@"));
  // `[transport]` of the Vercel handler is `mcp` for Streamable HTTP.
  const path = parts.map((part) => (/^\[transport\]$/.test(part) ? "mcp" : part));
  if (path.some((part) => /[[\]()]/.test(part))) return null;
  return { path: `/${path.join("/")}`, file, certain: !parts.includes("[transport]") };
}
