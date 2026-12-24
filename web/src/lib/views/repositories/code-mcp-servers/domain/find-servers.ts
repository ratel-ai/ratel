import { cutText } from "@/lib/platform/storable";
import {
  byEntryPreference,
  nearest,
  ownerOf,
  projectsOf,
  type TreeFile,
} from "../../code-agents/domain/candidates";
import type { Language } from "../../code-agents/domain/frameworks";
import { dirname, isDockerfile, isInside } from "../../code-agents/domain/paths";
import { MAX_DOCKERFILES, type ServerContainerFacts } from "./container";
import { type FileDigest, MAX_NAME, type SourceDigests, TOOL_NAME } from "./digest";
import type { DockerfileFacts } from "./dockerfile";
import { endpointOf } from "./endpoint";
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
  /** The names of the tools its own files register. */
  tools: string[];
  /** The names of tools its project defines and it may register; empty unless `dynamicTools`. */
  possibleTools: string[];
  /** It also takes tools whose names the code does not show. */
  dynamicTools: boolean;
  dockerfilePath: string | null;
  /** What an eval needs to build its container and to reach it. */
  container: ServerContainerFacts;
};

/** The most servers one detection keeps. */
export const MAX_SERVERS = 50;
const MAX_TOOLS = 500;
const MAX_POSSIBLE_TOOLS = 2_000;
/** How deep, and over how many files, a server's own files follow its imports. */
const IMPORT_DEPTH = 6;
const MAX_FILES = 400;

export function findServers(
  files: readonly TreeFile[],
  digests: SourceDigests,
  dockerfiles: readonly DockerfileFacts[] = [],
): DetectedServer[] {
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
    const name = cutText(resolve(entry.server.name, entry, digests.files), MAX_NAME);
    const registered = registrationsOf(entry, members, digests.files);
    const dynamic = entry.server.dynamic || registered.dynamic || registered.tools.length === 0;
    // A server that lists definitions by itself names its tools in them, in its own files.
    const own = entry.server.dynamic ? definitionsOf(members, digests.files) : [];
    const server: DetectedServer = {
      folder: project.folder,
      language: entry.language,
      entryPoint: entry.path,
      name,
      packageName: digests.packageNames.get(project.manifestPath) ?? null,
      framework: entry.server.framework,
      transports: transportsIn(members, digests.files),
      tools: [...new Set([...registered.tools, ...own])].slice(0, MAX_TOOLS),
      possibleTools: [],
      dynamicTools: dynamic,
      dockerfilePath: nearest(files, project.folder, isDockerfile),
      container: {
        dockerfiles: nearestFirst(dockerfiles, project.folder),
        endpoint: endpointOf(entry.path, importers),
      },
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
  const defined = toolsByProject(all, digests.files, projects);
  // A tool that a server registers by name is that server's: no evidence for another one.
  const taken = new Set(kept.flatMap((server) => server.tools));
  return kept
    .map((server) => ({
      ...server,
      possibleTools: server.dynamicTools
        ? [...(defined.get(projectKey(server)) ?? [])]
            .filter((name) => !taken.has(name))
            .sort()
            .slice(0, MAX_POSSIBLE_TOOLS)
        : [],
    }))
    .sort((a, b) => a.folder.localeCompare(b.folder) || a.entryPoint.localeCompare(b.entryPoint));
}

function merge(into: DetectedServer, other: DetectedServer): void {
  into.tools = [...new Set([...into.tools, ...other.tools])].slice(0, MAX_TOOLS);
  into.transports = [...new Set([...into.transports, ...other.transports])].sort();
  into.dynamicTools ||= other.dynamicTools;
  into.container.endpoint ??= other.container.endpoint;
}

/** Those in the folder of the server and above it, the nearest first, then the others. */
function nearestFirst(dockerfiles: readonly DockerfileFacts[], folder: string): DockerfileFacts[] {
  const distance = ({ path }: DockerfileFacts) => {
    const at = dirname(path);
    const above = folder === at || isInside(folder, at);
    return above ? folder.length - at.length : Number.MAX_SAFE_INTEGER;
  };
  return [...dockerfiles]
    .sort((a, b) => distance(a) - distance(b) || a.path.localeCompare(b.path))
    .slice(0, MAX_DOCKERFILES);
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
): { tools: string[]; dynamic: boolean } {
  const tools: string[] = [];
  let dynamic = false;
  for (const path of members) {
    const file = files.get(path);
    if (!file) continue;
    for (const { name: written, receiver } of file.registered) {
      // `@agent.tool` is another framework's: in Python the receiver is the server's variable.
      if (file.language === "python" && !isServerVariable(receiver, entry)) continue;
      const name = toolName(written, file, files);
      if (name === null) dynamic = true;
      else tools.push(name);
    }
  }
  return { tools, dynamic };
}

function isServerVariable(receiver: string | null, entry: FileDigest): boolean {
  const last = (path: string | null | undefined) => path?.slice(path.lastIndexOf(".") + 1);
  const variable = last(entry.server?.variable);
  return last(receiver) === variable || /mcp|server/i.test(last(receiver) ?? "");
}

function definitionsOf(paths: Iterable<string>, files: ReadonlyMap<string, FileDigest>): string[] {
  return [...paths].flatMap((path) => {
    const file = files.get(path);
    return file?.defined.flatMap((written) => toolName(written, file, files) ?? []) ?? [];
  });
}

/** The tools that the files of each project define or register anywhere, by project. */
function toolsByProject(
  all: readonly FileDigest[],
  files: ReadonlyMap<string, FileDigest>,
  projects: ReturnType<typeof projectsOf>,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const file of all) {
    if (file.defined.length === 0 && file.registered.length === 0) continue;
    const project = ownerOf(file.path, file.language, projects);
    if (!project) continue;
    const key = projectKey(project);
    const names = out.get(key) ?? new Set();
    out.set(key, names);
    for (const written of [...file.defined, ...file.registered.map((one) => one.name)]) {
      const name = toolName(written, file, files);
      if (name !== null) names.add(name);
    }
  }
  return out;
}

function projectKey({ language, folder }: { language: Language; folder: string }): string {
  return `${language}:${folder}`;
}

function transportsIn(
  members: ReadonlySet<string>,
  files: ReadonlyMap<string, FileDigest>,
): Transport[] {
  return [...new Set([...members].flatMap((path) => files.get(path)?.transports ?? []))].sort();
}

/** A name that a tool can have, or null. */
function toolName(
  written: FileDigest["defined"][number],
  file: FileDigest,
  files: ReadonlyMap<string, FileDigest>,
): string | null {
  const name = resolve(written, file, files);
  return name !== null && TOOL_NAME.test(name) ? name : null;
}

/** The text of a name: written, or held by a constant of a file that this one imports. */
function resolve(
  written: FileDigest["defined"][number],
  file: FileDigest,
  files: ReadonlyMap<string, FileDigest>,
): string | null {
  if (written === null) return null;
  if ("text" in written) return written.text.trim() || null;
  for (const path of file.imports) {
    const constants = files.get(path)?.constants ?? {};
    if (Object.hasOwn(constants, written.imported)) return constants[written.imported];
  }
  return null;
}
