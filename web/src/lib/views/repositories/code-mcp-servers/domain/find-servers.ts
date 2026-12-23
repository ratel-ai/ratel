import {
  byEntryPreference,
  nearest,
  ownerOf,
  projectsOf,
  type TreeFile,
} from "../../code-agents/domain/candidates";
import type { Language } from "../../code-agents/domain/frameworks";
import { isDockerfile } from "../../code-agents/domain/paths";
import type { FileDigest, ServerTool, SourceDigests } from "./digest";
import type { ServerFramework, Transport } from "./frameworks";

/**
 * The MCP servers a repository provides (no I/O), from the digests of its sources. A server is a
 * file that builds one. Its own files are those it imports, and those that import it; its tools are
 * the ones they register. When the server takes tools that its files do not name (a registry that
 * the caller passes), the tool definitions of its project folder are its possible tools: evidence
 * for the link, never shown as a fact.
 */

export type DetectedServer = {
  /** The project folder; `""` is the repository's root. */
  folder: string;
  language: Language;
  /** The file that builds the server. */
  entryPoint: string;
  /** The name the code gives it; null when the code computes it. */
  name: string | null;
  /** The package name of its project, without the scope. */
  packageName: string | null;
  framework: ServerFramework;
  /** The transports its files show; empty when they show none. */
  transports: Transport[];
  tools: ServerTool[];
  /** The names of tools its project defines and it may register; empty unless `dynamicTools`. */
  possibleTools: string[];
  /** It also takes tools whose names the code does not show. */
  dynamicTools: boolean;
  dockerfilePath: string | null;
};

/** The most servers one detection keeps. */
export const MAX_SERVERS = 50;
const MAX_TOOLS = 500;
const MAX_POSSIBLE_TOOLS = 2_000;
/** How deep, and over how many files, a server's own files follow its imports. */
const IMPORT_DEPTH = 6;
const MAX_FILES = 400;

export function findServers(files: readonly TreeFile[], digests: SourceDigests): DetectedServer[] {
  const projects = projectsOf(files);
  const all = [...digests.files.values()].sort((a, b) => byEntryPreference(a.path, b.path));
  const entries = all.filter((file) => file.server !== null);
  const entryPaths = new Set(entries.map((file) => file.path));
  const importers = importersOf(all);

  const found: DetectedServer[] = [];
  for (const entry of entries) {
    const project = ownerOf(entry.path, entry.language, projects);
    if (!project || !entry.server) continue;
    const members = membersOf(entry, digests.files, entryPaths, importers);
    const name = resolve(entry.server.name, entry, digests.files);
    const registered = registrationsOf(entry, members, digests.files);
    const dynamic = entry.server.dynamic || registered.dynamic || registered.tools.length === 0;
    // A server that lists definitions by itself names its tools in them, in its own files.
    const own = entry.server.dynamic ? definitionsOf([...members], digests.files, true) : [];
    const server: DetectedServer = {
      folder: project.folder,
      language: entry.language,
      entryPoint: entry.path,
      name,
      packageName: digests.packageNames.get(project.manifestPath) ?? null,
      framework: entry.server.framework,
      transports: transportsIn(members, digests.files),
      tools: uniqueTools([...registered.tools, ...own]).slice(0, MAX_TOOLS),
      possibleTools: [],
      dynamicTools: dynamic,
      dockerfilePath: nearest(files, project.folder, isDockerfile),
    };
    // One server built in two files (its stdio and its HTTP entry) is one server.
    const twin = found.find(
      (other) =>
        name !== null &&
        other.name === name &&
        other.folder === server.folder &&
        other.language === server.language,
    );
    if (!twin) found.push(server);
    else merge(twin, server);
  }

  const kept = found.slice(0, MAX_SERVERS);
  return kept
    .map((server) => ({
      ...server,
      possibleTools: server.dynamicTools
        ? possibleToolsOf(server, kept, all, digests.files, projects)
        : [],
    }))
    .sort((a, b) => a.folder.localeCompare(b.folder) || a.entryPoint.localeCompare(b.entryPoint));
}

function merge(into: DetectedServer, other: DetectedServer): void {
  into.tools = uniqueTools([...into.tools, ...other.tools]).slice(0, MAX_TOOLS);
  into.transports = [...new Set([...into.transports, ...other.transports])].sort();
  into.dynamicTools ||= other.dynamicTools;
}

/** The files that are a server's own: its imports, and the files that import it. */
function membersOf(
  entry: FileDigest,
  files: ReadonlyMap<string, FileDigest>,
  entryPaths: ReadonlySet<string>,
  importers: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const members = new Set([entry.path]);
  let frontier = [entry.path];
  for (let depth = 0; depth < IMPORT_DEPTH && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const path of frontier) {
      for (const imported of files.get(path)?.imports ?? []) {
        // Another server's file is that server's.
        if (members.has(imported) || entryPaths.has(imported) || members.size >= MAX_FILES)
          continue;
        members.add(imported);
        next.push(imported);
      }
    }
    frontier = next;
  }
  for (const importer of importers.get(entry.path) ?? []) {
    const servers = (files.get(importer)?.imports ?? []).filter((path) => entryPaths.has(path));
    if (servers.length === 1 && !entryPaths.has(importer)) members.add(importer);
  }
  return members;
}

function importersOf(files: readonly FileDigest[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const file of files) {
    for (const imported of file.imports)
      out.set(imported, [...(out.get(imported) ?? []), file.path]);
  }
  return out;
}

function registrationsOf(
  entry: FileDigest,
  members: ReadonlySet<string>,
  files: ReadonlyMap<string, FileDigest>,
): { tools: ServerTool[]; dynamic: boolean } {
  const tools: ServerTool[] = [];
  let dynamic = false;
  for (const path of members) {
    const file = files.get(path);
    if (!file) continue;
    for (const { name: written, description, receiver } of file.registered) {
      // `@agent.tool` is another framework's: in Python the receiver is the server's variable.
      if (file.language === "python" && !isServerVariable(receiver, entry)) continue;
      const name = resolve(written, file, files);
      if (name === null) dynamic = true;
      else tools.push({ name, description });
    }
  }
  return { tools, dynamic };
}

function isServerVariable(receiver: string | null, entry: FileDigest): boolean {
  const last = (path: string | null | undefined) => path?.slice(path.lastIndexOf(".") + 1);
  const variable = last(entry.server?.variable);
  return last(receiver) === variable || /mcp|server/i.test(last(receiver) ?? "");
}

function definitionsOf(
  paths: readonly string[],
  files: ReadonlyMap<string, FileDigest>,
  describe: boolean,
): ServerTool[] {
  return paths.flatMap((path) => {
    const file = files.get(path);
    if (!file) return [];
    return file.defined.flatMap(({ name: written, description }) => {
      const name = resolve(written, file, files);
      return name === null ? [] : [{ name, description: describe ? description : null }];
    });
  });
}

/**
 * The tools that the project of a server defines or registers anywhere, less its own and those
 * another server of the repository registers.
 */
function possibleToolsOf(
  server: DetectedServer,
  servers: readonly DetectedServer[],
  all: readonly FileDigest[],
  files: ReadonlyMap<string, FileDigest>,
  projects: ReturnType<typeof projectsOf>,
): string[] {
  const taken = new Set(servers.flatMap((other) => other.tools.map((tool) => tool.name)));
  const names = new Set<string>();
  for (const file of all) {
    if (file.language !== server.language) continue;
    if (file.defined.length === 0 && file.registered.length === 0) continue;
    if (ownerOf(file.path, file.language, projects)?.folder !== server.folder) continue;
    for (const { name: written } of [...file.defined, ...file.registered]) {
      const name = resolve(written, file, files);
      if (name !== null && !taken.has(name)) names.add(name);
    }
  }
  return [...names].sort().slice(0, MAX_POSSIBLE_TOOLS);
}

function transportsIn(
  members: ReadonlySet<string>,
  files: ReadonlyMap<string, FileDigest>,
): Transport[] {
  return [...new Set([...members].flatMap((path) => files.get(path)?.transports ?? []))].sort();
}

/** The text of a name: written, or held by a constant of the file or of a file it imports. */
function resolve(
  written: FileDigest["defined"][number]["name"],
  file: FileDigest,
  files: ReadonlyMap<string, FileDigest>,
): string | null {
  if (written === null) return null;
  if ("text" in written) return written.text.trim() || null;
  const own = file.constants.get(written.constant);
  if (own !== undefined) return own;
  for (const path of file.imports) {
    const imported = files.get(path)?.constants.get(written.constant);
    if (imported !== undefined) return imported;
  }
  return null;
}

function uniqueTools(tools: readonly ServerTool[]): ServerTool[] {
  const byName = new Map<string, ServerTool>();
  for (const tool of tools) {
    const known = byName.get(tool.name);
    if (!known) byName.set(tool.name, tool);
    else if (!known.description && tool.description) byName.set(tool.name, tool);
  }
  return [...byName.values()];
}
