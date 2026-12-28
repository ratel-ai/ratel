import {
  FRAMEWORKS,
  type FrameworkId,
  importedFrameworks,
  LANGUAGES,
  type Language,
} from "./frameworks";
import type { KeyAnchor } from "./key-anchors";
import {
  basename,
  dirname,
  isDockerfile,
  isIgnored,
  isInside,
  isRatelConfig,
  isSecretPath,
  isSource,
  MANIFESTS,
} from "./paths";

/**
 * The static rules of the detection (no I/O): from a repository's tree and the files it read,
 * the folders that hold an agent. A folder with a manifest (`pyproject.toml`, `requirements.txt`,
 * `package.json`) is a project; a project whose sources import an agent framework holds one agent.
 */

/** A file of the tree; `size` is in bytes when the tree gave it. */
export type TreeFile = { path: string; size?: number };

/** A folder that holds an agent, or a place where its code sets an agent key, as the static rules see it. */
export type Candidate = {
  /** The project's folder; `""` is the repository's root. */
  folder: string;
  language: Language;
  /** The agent key of the traces that the entry point sets; `""` or absent for an agent found by its folder. */
  agentKey?: string;
  framework: FrameworkId;
  /** The source file that defines the agent, or that sets its agent key. */
  entryPoint: string;
  manifestPath: string;
  /** The nearest Dockerfile in the folder or above it. */
  dockerfilePath: string | null;
  /** The nearest `ratel.yaml` in the folder or above it. */
  configPath: string | null;
};

/** What the static rules read at most: the files, and the size of one file. */
export const SCAN_LIMITS = { files: 400, fileBytes: 256 * 1024 } as const;

/** A folder with a manifest: one project of the tree. */
export type Project = { folder: string; language: Language; manifestPath: string };

/** Names that usually hold an agent's definition: they win a tie for the entry point. */
const ENTRY_NAMES = new Set([
  "main",
  "__main__",
  "agent",
  "agents",
  "app",
  "index",
  "server",
  "graph",
  "crew",
  "run",
  "bot",
  "assistant",
  "runner",
]);

/**
 * Words of a path that point to agent code: the general ones and the frameworks' vendors. A
 * source whose folders and name hold more of them is read first, so an agent deep in a large
 * repository is still within {@link SCAN_LIMITS}.
 */
const AGENT_WORDS = new Set([
  "agent",
  "agents",
  "runtime",
  "runner",
  "llm",
  "llms",
  "ai",
  "bot",
  "assistant",
  "graph",
  "crew",
  "workflow",
  "workflows",
  "claude",
  "anthropic",
  "openai",
  "langgraph",
  "langchain",
  "mastra",
  "pydantic",
  "crewai",
]);

/**
 * The files the static rules read: every manifest, then the sources of each project, those with
 * the most agent words in their path first, then the likely entry points, at most {@link SCAN_LIMITS}. A secret file is never in the list.
 */
export function filesToScan(files: readonly TreeFile[]): string[] {
  const projects = projectsOf(files);
  const manifests = projects.map((project) => project.manifestPath);
  const sources = files
    .filter((file) => (file.size ?? 0) <= SCAN_LIMITS.fileBytes && !isSecretPath(file.path))
    .filter((file) => LANGUAGES.some((language) => ownerOf(file.path, language, projects)))
    .map((file) => file.path)
    .sort((a, b) => agentWordCount(b) - agentWordCount(a) || byEntryPreference(a, b));
  return [...new Set([...manifests, ...sources])].slice(0, SCAN_LIMITS.files);
}

/**
 * The agents of a repository: one per project whose sources import an agent framework. The
 * framework is the first of {@link FRAMEWORKS} that a source imports; the entry point is the
 * source that imports it with the most agent-like name, then the shallowest, then by path.
 * `contents` holds the files {@link filesToScan} named; a missing one counts as empty.
 */
export function findCandidates(
  files: readonly TreeFile[],
  contents: ReadonlyMap<string, string>,
): Candidate[] {
  const projects = projectsOf(files);
  const candidates: Candidate[] = [];
  for (const project of projects) {
    const imports = files
      .map((file) => file.path)
      .filter((path) => ownerOf(path, project.language, projects) === project)
      .flatMap((path) => {
        const source = contents.get(path);
        if (source === undefined) return [];
        const frameworks = importedFrameworks(project.language, source);
        return frameworks.length > 0 ? [{ path, framework: frameworks[0] }] : [];
      });
    if (imports.length === 0) continue;
    const framework = FRAMEWORKS.find((rule) => imports.some((i) => i.framework === rule.id))
      ?.id as FrameworkId;
    const entryPoint = imports
      .filter((i) => i.framework === framework)
      .map((i) => i.path)
      .sort(byEntryPreference)[0];
    candidates.push({
      folder: project.folder,
      language: project.language,
      framework,
      entryPoint,
      manifestPath: project.manifestPath,
      dockerfilePath: nearest(files, project.folder, isDockerfile),
      configPath: nearest(files, project.folder, isRatelConfig),
    });
  }
  return candidates;
}

/**
 * The agents found where the code sets an agent key of the traces: one per anchor, in the project
 * that holds the anchor's file. The project must hold an agent by {@link findCandidates} (its
 * framework is the agent's), or the anchor's file must import an agent framework itself. An anchor
 * outside any project, or in a project with no agent framework, is no agent: `eligible` says it
 * before the anchors are chosen, so a key goes to a file that can hold its agent.
 */
export function keyedPlaces(
  files: readonly TreeFile[],
  byFolder: readonly Candidate[],
  contents: ReadonlyMap<string, string>,
): { eligible(path: string): boolean; candidate(anchor: KeyAnchor): Candidate | null } {
  const projects = projectsOf(files);
  const placeOf = (path: string) => {
    const language = LANGUAGES.find((lang) => isSource(path, lang));
    const project = language ? ownerOf(path, language, projects) : null;
    if (!language || !project) return null;
    const own = importedFrameworks(language, contents.get(path) ?? "")[0];
    const folderAgent = byFolder.find(
      (c) => c.language === language && c.folder === project.folder,
    );
    const framework = own ?? folderAgent?.framework;
    return framework ? { language, project, framework } : null;
  };
  return {
    eligible: (path) => placeOf(path) !== null,
    candidate(anchor) {
      const place = placeOf(anchor.path);
      if (!place) return null;
      const { language, project, framework } = place;
      return {
        folder: project.folder,
        language,
        agentKey: anchor.agentKey,
        framework,
        entryPoint: anchor.path,
        manifestPath: project.manifestPath,
        dockerfilePath: nearest(files, project.folder, isDockerfile),
        configPath: nearest(files, project.folder, isRatelConfig),
      };
    },
  };
}

/** Whether a path is a source of a project of the tree: no test, no dependency, no secret. */
export function projectSources(files: readonly TreeFile[]): (path: string) => boolean {
  const projects = projectsOf(files);
  return (path) => LANGUAGES.some((language) => ownerOf(path, language, projects) !== null);
}

/** The projects of the tree: one per folder and language, with its manifest. */
export function projectsOf(files: readonly TreeFile[]): Project[] {
  const byKey = new Map<string, Project>();
  for (const { path } of files) {
    const language = MANIFESTS[basename(path)];
    if (!language || isIgnored(path)) continue;
    const folder = dirname(path);
    const key = `${language}:${folder}`;
    const known = byKey.get(key);
    // `pyproject.toml` says more than `requirements.txt`.
    if (!known || basename(path) === "pyproject.toml") {
      byKey.set(key, { folder, language, manifestPath: path });
    }
  }
  return [...byKey.values()].sort((a, b) => a.folder.localeCompare(b.folder));
}

/** The deepest project of the language that holds a source file, or null. */
export function ownerOf(
  path: string,
  language: Language,
  projects: readonly Project[],
): Project | null {
  if (isIgnored(path) || isSecretPath(path) || !isSource(path, language)) return null;
  let owner: Project | null = null;
  for (const project of projects) {
    if (project.language !== language || !isInside(path, project.folder)) continue;
    if (!owner || project.folder.length > owner.folder.length) owner = project;
  }
  return owner;
}

/** The file in `folder` or the nearest folder above it that matches, preferring the plain name. */
export function nearest(
  files: readonly TreeFile[],
  folder: string,
  matches: (path: string) => boolean,
): string | null {
  for (let level: string | null = folder; level !== null; level = parentOf(level)) {
    const here = files
      .map((file) => file.path)
      .filter((path) => dirname(path) === level && matches(path) && !isIgnored(path))
      .sort((a, b) => basename(a).length - basename(b).length || a.localeCompare(b));
    if (here.length > 0) return here[0];
  }
  return null;
}

function parentOf(folder: string): string | null {
  return folder === "" ? null : dirname(folder);
}

export function byEntryPreference(a: string, b: string): number {
  return entryRank(a) - entryRank(b) || depth(a) - depth(b) || a.localeCompare(b);
}

function entryRank(path: string): number {
  const stem = basename(path).replace(/\.[^.]+$/, "");
  return ENTRY_NAMES.has(stem) ? 0 : 1;
}

/** How many of the path's folder names and name parts are agent words: `agent/runtime/claude/runner.ts` is 4. */
function agentWordCount(path: string): number {
  const parts = path
    .replace(/\.[^./]+$/, "")
    .toLowerCase()
    .split(/[/._-]+/);
  return parts.filter((part) => AGENT_WORDS.has(part)).length;
}

function depth(path: string): number {
  return path.split("/").length;
}
