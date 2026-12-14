import { getLogger } from "@/lib/platform/logger";
import type { RepositorySnapshot } from "../github/read";
import {
  type Candidate,
  filesToScan,
  findCandidates,
  keyedCandidates,
  projectSources,
  SCAN_LIMITS,
  type TreeFile,
} from "./domain/candidates";
import { CONTEXT_LIMITS, contextPaths, packContext } from "./domain/context";
import type { AgentFacts } from "./domain/facts";
import { localImports } from "./domain/imports";
import { findKeyAnchors, type KeyRelation, searchableKeys } from "./domain/key-anchors";
import { type DetectedAgent, planDetection, type StoredAgent } from "./domain/merge";
import { basename, isIgnored, isSecretPath } from "./domain/paths";
import { STATIC_FRAMEWORKS, staticFacts, withFallback } from "./domain/static-facts";
import type { CodeAgentStore, FactsModel } from "./ports";

/**
 * Detects the agents of a linked repository at one commit and stores them. The static rules find
 * each candidate: a project folder that imports an agent framework, and each place where the code
 * sets an agent key of the project's traces as a string (one app can hold many agents: its
 * pipelines). An app folder whose code sets keys is its keyed agents, not one more agent. Then the
 * model (one call per candidate, when the deployment has one) fills its name, model, prompts and
 * tools from at most 40 files and 200 KiB: the entry point, the files it imports, then its
 * neighbors, never a secret file. The static rules of the Vercel AI SDK fill what the model left
 * empty. A failed model call is logged and named in the result. A field the customer fixed stays;
 * an agent no longer found becomes `missing`.
 */

export type DetectDeps = {
  /** Null when the deployment has no model: the agents keep their static facts only. */
  model: FactsModel | null;
  store: CodeAgentStore;
  /** The agent keys of the project's traces. Without it, agents are found by folder only. */
  traceKeys?(projectId: string): Promise<TraceKeys>;
  now(): Date;
};

/** The agent keys of the traces, and the links a person chose (their keys are never searched). */
export type TraceKeys = {
  keys: readonly KeyRelation[];
  manualLinks: readonly { codeAgentId: string; agentKey: string }[];
};

export type DetectResult = {
  sha: string;
  /** The agents found: the folder, and `#` and the agent key for an agent found by its key. */
  found: string[];
  /** The agents with static facts only: no model, or its call failed. */
  staticOnly: string[];
  missing: number;
  /** The candidates past {@link MAX_CANDIDATES} or {@link MAX_KEY_AGENTS}, not detected. */
  skipped: number;
  /** The agent keys of the traces that the code sets: each is an agent. */
  keyed: string[];
  /** Each agent whose model call failed, with the error: it keeps its static facts. */
  factsErrors: { agent: string; error: string }[];
  /** Why the search of the agent keys did not end, or null: no agent is marked missing then. */
  keySearchError: string | null;
};

/** How many files are read from GitHub at once. */
const READ_CONCURRENCY = 8;
/** The most agents found by folder that one detection reads, one model call each. */
export const MAX_CANDIDATES = 10;
/** The most agents found by agent key that one detection reads, one model call each. */
export const MAX_KEY_AGENTS = 20;
/** How many model calls run at once. */
const MODEL_CONCURRENCY = 4;
/** How deep the context follows the entry point's imports. */
const IMPORT_DEPTH = 2;

const NO_FACTS: AgentFacts = { name: null, model: null, prompts: [], tools: [] };

const log = getLogger("repositories/code-agents");

export async function detectCodeAgents(
  input: { projectId: string; repositoryId: number; snapshot: RepositorySnapshot },
  deps: DetectDeps,
): Promise<DetectResult> {
  const { projectId, repositoryId, snapshot } = input;
  const files: TreeFile[] = snapshot.tree
    .filter((entry) => entry.type === "file")
    .map(({ path, size }) => ({ path, size }));
  const known = new Map<string, string>();
  const read = cachedReader(snapshot, known);
  const scanned = await readAll(filesToScan(files), read);
  const byFolder = findCandidates(files, scanned);
  const stored = await deps.store.list(projectId, repositoryId);
  const search = await searchKeys(snapshot, files, byFolder, stored, known, projectId, deps);
  const keyed = search.candidates;
  // An app folder whose code sets agent keys is its keyed agents, unless a person linked it.
  const manuallyLinked = new Set(search.manualLinks.map((link) => link.codeAgentId));
  const folders = byFolder.filter(
    (candidate) =>
      !keyed.some((k) => k.language === candidate.language && k.folder === candidate.folder) ||
      stored.some(
        (agent) =>
          !agent.agentKey &&
          agent.folder === candidate.folder &&
          agent.language === candidate.language &&
          manuallyLinked.has(agent.id),
      ),
  );
  // Each candidate is a model call the customer pays for, and the job must end well inside the
  // reaper's window: past the caps, the rest wait for a correction of the repository's layout.
  const candidates = [...keyed.slice(0, MAX_KEY_AGENTS), ...folders.slice(0, MAX_CANDIDATES)];

  const facts = await mapLimit(candidates, MODEL_CONCURRENCY, (candidate) =>
    factsOf(candidate, files, read, { projectId, repositoryId }, deps.model),
  );
  const detected: DetectedAgent[] = candidates.map((candidate, i) => {
    const { model, statics } = facts[i];
    const agentFacts = withFallback(model ?? NO_FACTS, statics);
    return {
      folder: candidate.folder,
      language: candidate.language,
      agentKey: candidate.agentKey,
      status: model ? "detected" : "static",
      fields: {
        name: candidate.agentKey || (agentFacts.name ?? defaultName(candidate, snapshot.fullName)),
        entryPoint: candidate.entryPoint,
        framework: candidate.framework,
        model: agentFacts.model,
        prompts: agentFacts.prompts,
        tools: agentFacts.tools,
        dockerfilePath: candidate.dockerfilePath,
        configPath: candidate.configPath,
      },
    };
  });

  const plan = planDetection(stored, detected);
  const now = deps.now();
  await deps.store.save({ projectId, repositoryId, sha: snapshot.sha, now }, plan.save);
  // A cut tree, a capped list or a failed key search does not show every agent: none is marked
  // missing then.
  const complete =
    !snapshot.truncated &&
    folders.length <= MAX_CANDIDATES &&
    keyed.length <= MAX_KEY_AGENTS &&
    search.error === null;
  const missing = complete ? plan.missing : [];
  await deps.store.markMissing(missing, { sha: snapshot.sha, now });
  return {
    sha: snapshot.sha,
    found: candidates.map(labelOf),
    staticOnly: candidates.filter((_, i) => !facts[i].model).map(labelOf),
    missing: missing.length,
    skipped: folders.length + keyed.length - candidates.length,
    keyed: keyed.slice(0, MAX_KEY_AGENTS).map((candidate) => candidate.agentKey ?? ""),
    factsErrors: candidates.flatMap((candidate, i) => {
      const error = facts[i].error;
      return error ? [{ agent: labelOf(candidate), error }] : [];
    }),
    keySearchError: search.error,
  };
}

/**
 * The agents found where the code sets an agent key of the traces. The repository's sources come
 * from one download of its tarball, and only those that hold a key are kept (also in `known`, so
 * the context reads them from there).
 */
async function searchKeys(
  snapshot: RepositorySnapshot,
  files: readonly TreeFile[],
  byFolder: readonly Candidate[],
  stored: readonly StoredAgent[],
  known: Map<string, string>,
  projectId: string,
  deps: DetectDeps,
): Promise<{
  candidates: Candidate[];
  manualLinks: TraceKeys["manualLinks"];
  error: string | null;
}> {
  if (!deps.traceKeys) return { candidates: [], manualLinks: [], error: null };
  let traceKeys: TraceKeys;
  try {
    traceKeys = await deps.traceKeys(projectId);
  } catch (error) {
    log.warn(
      { project_id: projectId, err: error },
      "agent keys not read; agents found by folder only",
    );
    return { candidates: [], manualLinks: [], error: failure("agent keys not read", error) };
  }
  const { manualLinks } = traceKeys;
  // The keys of the agents found by key before stay searched while the traces are quiet: an
  // agent does not flip back to its folder when its key leaves the traces' window.
  const relations = [
    ...traceKeys.keys,
    ...[...new Set(stored.map((agent) => agent.agentKey ?? ""))]
      .filter((key) => key && !traceKeys.keys.some((k) => k.agentKey === key))
      .map((agentKey) => ({ agentKey, callers: [] })),
  ];
  // A key a person linked is their choice: no detected agent takes it.
  const manualKeys = new Set(manualLinks.map((link) => link.agentKey));
  const keys = searchableKeys(relations).filter((key) => !manualKeys.has(key.agentKey));
  if (keys.length === 0 || !snapshot.readFiles) return { candidates: [], manualLinks, error: null };
  const isProjectSource = projectSources(files);
  try {
    const sources = await snapshot.readFiles({
      keep: (path) => isProjectSource(path) && !isSecretPath(path),
      maxFileBytes: SCAN_LIMITS.fileBytes,
      accept: (text) => keys.some((key) => text.includes(key.agentKey)),
    });
    for (const [path, text] of sources) known.set(path, text);
    const anchors = findKeyAnchors(relations, sources).filter((anchor) =>
      keys.some((key) => key.agentKey === anchor.agentKey),
    );
    return {
      candidates: keyedCandidates(anchors, files, byFolder, sources),
      manualLinks,
      error: null,
    };
  } catch (error) {
    log.warn(
      { project_id: projectId, err: error },
      "agent keys not searched in the code; agents found by folder only",
    );
    return {
      candidates: [],
      manualLinks,
      error: failure("the code was not searched for agent keys", error),
    };
  }
}

/**
 * The model's facts of a candidate (null with no model or when its call fails, with the error),
 * and the facts the static rules read from the same files.
 */
async function factsOf(
  candidate: Candidate,
  files: readonly TreeFile[],
  read: (path: string) => Promise<string | null>,
  at: { projectId: string; repositoryId: number },
  model: FactsModel | null,
): Promise<{ model: AgentFacts | null; statics: AgentFacts; error: string | null }> {
  const imports = await importsOf(candidate, files, read);
  const contents = await readAll(contextPaths(candidate, files, imports), read);
  const context = packContext([...contents].map(([path, content]) => ({ path, content })));
  // Only the agent's own code: a neighbor in the same app can be another agent.
  const own = new Set([candidate.entryPoint, ...imports]);
  const statics = STATIC_FRAMEWORKS.has(candidate.framework)
    ? staticFacts(context.filter((file) => own.has(file.path)))
    : NO_FACTS;
  if (!model) return { model: null, statics, error: null };
  try {
    const facts =
      (await model.extract({ projectId: at.projectId, candidate, files: context })) ?? NO_FACTS;
    return { model: facts, statics, error: null };
  } catch (error) {
    // The call is also recorded where it is made; the agent keeps its static facts.
    log.warn(
      {
        project_id: at.projectId,
        repository_id: at.repositoryId,
        agent: labelOf(candidate),
        err: error,
      },
      "code agent facts not read by the model; the agent keeps its static facts",
    );
    return { model: null, statics, error: failure("the model call failed", error) };
  }
}

/** The repository files the entry point imports, and theirs, {@link IMPORT_DEPTH} deep. */
async function importsOf(
  candidate: Candidate,
  files: readonly TreeFile[],
  read: (path: string) => Promise<string | null>,
): Promise<string[]> {
  const tree = new Set(files.map((file) => file.path));
  const out: string[] = [];
  let frontier = [candidate.entryPoint];
  for (let depth = 0; depth < IMPORT_DEPTH && frontier.length > 0; depth++) {
    const sources = await readAll(frontier, read);
    const next: string[] = [];
    for (const [path, source] of sources) {
      const imported = localImports(
        { path, source, folder: candidate.folder, language: candidate.language },
        tree,
      );
      for (const found of imported) {
        if (found === candidate.entryPoint || out.includes(found)) continue;
        if (isSecretPath(found) || isIgnored(found)) continue;
        out.push(found);
        next.push(found);
      }
    }
    frontier = next;
  }
  return out.slice(0, CONTEXT_LIMITS.files);
}

/** The repository's last name part for an agent at the root, else the folder's last part. */
function defaultName(candidate: Candidate, fullName: string): string {
  return basename(candidate.folder || fullName);
}

function labelOf(candidate: Candidate): string {
  return candidate.agentKey ? `${candidate.folder}#${candidate.agentKey}` : candidate.folder;
}

/** A short, secret-free sentence of a failure, for the job's result and the console. */
function failure(what: string, error: unknown): string {
  const name = error instanceof Error ? error.message : String(error);
  return `${what}: ${name.slice(0, 200)}`;
}

/** Reads each file once, from `known` first, and never a secret file. */
function cachedReader(
  snapshot: RepositorySnapshot,
  known: ReadonlyMap<string, string>,
): (path: string) => Promise<string | null> {
  const cache = new Map<string, Promise<string | null>>();
  return (path) => {
    if (isSecretPath(path)) return Promise.resolve(null);
    const text = known.get(path);
    if (text !== undefined) return Promise.resolve(text);
    let pending = cache.get(path);
    if (!pending) {
      pending = snapshot.readFile(path);
      cache.set(path, pending);
    }
    return pending;
  };
}

/** The files that exist among `paths`, in their order, read a few at a time. */
async function readAll(
  paths: readonly string[],
  read: (path: string) => Promise<string | null>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < paths.length; i += READ_CONCURRENCY) {
    const batch = paths.slice(i, i + READ_CONCURRENCY);
    const contents = await Promise.all(batch.map(read));
    batch.forEach((path, j) => {
      const content = contents[j];
      if (content !== null) out.set(path, content);
    });
  }
  return out;
}

/** `work` over `items`, at most `limit` at once, the results in the items' order. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i]);
    }
  });
  await Promise.all(runners);
  return out;
}
