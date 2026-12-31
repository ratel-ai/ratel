import { getLogger } from "@/lib/platform/logger";
import type { RepositorySnapshot } from "../github/read";
import {
  type Candidate,
  filesToScan,
  findCandidates,
  keyedPlaces,
  projectSources,
  SCAN_LIMITS,
  type TreeFile,
} from "./domain/candidates";
import { CONTEXT_LIMITS, contextPaths, packContext } from "./domain/context";
import type { AgentFacts, ModelFacts } from "./domain/facts";
import { localImports } from "./domain/imports";
import { findKeyAnchors, type KeyRelation, searchableKeys } from "./domain/key-anchors";
import { agentId, type DetectedAgent, planDetection, type StoredAgent } from "./domain/merge";
import { basename, isFixturePath, isIgnored, isSecretPath } from "./domain/paths";
import { STATIC_FRAMEWORKS, staticFacts, withFallback } from "./domain/static-facts";
import type { CodeAgentStore, FactsModel } from "./ports";

/**
 * Detects the agents of a linked repository at one commit and stores them. The static rules find
 * each candidate: a project folder that imports an agent framework, and each place where the code
 * sets an agent key of the project's traces as a string (one app can hold many agents: its
 * pipelines). An app folder whose code sets keys is its keyed agents, not one more agent. Then the
 * model (one call per candidate, when the deployment has one) fills its name, model, prompts and
 * tools from at most 40 files and 200 KiB: the entry point, the files it imports, then its
 * neighbors, never a secret file. An agent whose model input did not change since its last call
 * keeps the facts of that call, and no call is made. The static rules of the Vercel AI SDK fill
 * what the model left empty. A failed model call is logged and named in the result. A field the
 * customer fixed stays; an agent no longer found becomes `missing`.
 */

export type DetectDeps = {
  /** Null when the deployment has no model: the agents keep their static facts only. */
  model: FactsModel | null;
  store: CodeAgentStore;
  /** The agent keys of the project's traces, and the links of its code agents. */
  traceKeys(projectId: string): Promise<TraceKeys>;
  now(): Date;
};

/** The agent keys of the traces, and the links of the code agents (`manual`: a person's choice). */
export type TraceKeys = {
  keys: readonly KeyRelation[];
  links: readonly { codeAgentId: string; agentKey: string; source: string }[];
};

/** What the key search found, the links it read, and why it did not end (null: it did). */
type KeySearch = { candidates: Candidate[]; links: TraceKeys["links"]; error: string | null };

export type DetectResult = {
  sha: string;
  /** The agents found: the folder, and `#` and the agent key for an agent found by its key. */
  found: string[];
  /** The agents with static facts only: no model, or its call failed. */
  staticOnly: string[];
  /** How many agents kept the facts of an earlier model call, because their input did not change. */
  reused: number;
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
/** How many model calls run at once: 30 calls end in 5 rounds, inside the job's 5 minutes. */
const MODEL_CONCURRENCY = 6;
/** How deep the context follows the entry point's imports. */
const IMPORT_DEPTH = 2;

const NO_FACTS: AgentFacts = { name: null, model: null, prompts: [], tools: [] };

const log = getLogger("repositories/code-agents");

/** The failures a person can act on, by the words of their error. */
const KNOWN_REASONS: readonly (readonly [RegExp, string])[] = [
  [/overloaded/i, "overloaded"],
  [/rate.?limit/i, "rate limited"],
  [/timed? ?out|ETIMEDOUT|abort/i, "timeout"],
  [/stopped: refusal/, "the model refused"],
  [/stopped: max_tokens/, "the answer was too long"],
  [/TarballTooLarge|too large|past the limit/i, "the repository is too large"],
  [/JSON/, "the answer was not JSON"],
];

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
  const folders = byFolder.filter((candidate) =>
    keepsFolderAgent(candidate, keyed, stored, search),
  );
  // Each candidate can be a model call Ratel pays for, and the job must end well inside the
  // reaper's window: past the caps, the rest wait for a correction of the repository's layout.
  const candidates = [...keyed.slice(0, MAX_KEY_AGENTS), ...folders.slice(0, MAX_CANDIDATES)];

  const lastFacts = new Map(stored.map((agent) => [agentId(agent), agent.modelFacts]));
  const facts = await mapLimit(candidates, MODEL_CONCURRENCY, (candidate) =>
    factsOf(
      candidate,
      files,
      read,
      { projectId, repositoryId },
      deps.model,
      lastFacts.get(agentId(candidate)) ?? null,
    ),
  );
  const detected: DetectedAgent[] = candidates.map((candidate, i) => {
    const { model, statics } = facts[i];
    const agentFacts = withFallback(model?.facts ?? NO_FACTS, statics);
    return {
      folder: candidate.folder,
      language: candidate.language,
      agentKey: candidate.agentKey,
      status: model ? "detected" : "static",
      modelFacts: model,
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
    reused: facts.filter((fact) => fact.reused).length,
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
 * Whether a folder's agent stays beside the agents its code sets keys for. An app folder whose
 * code sets agent keys is those agents, unless its folder agent holds a person's work (a
 * corrected field, a manual link) or a link to a key that no code sets. When the key search
 * failed, a folder that had keyed agents does not get its folder agent back.
 */
function keepsFolderAgent(
  candidate: Candidate,
  keyed: readonly Candidate[],
  stored: readonly StoredAgent[],
  search: KeySearch,
): boolean {
  const here = (agent: { language: string; folder: string }) =>
    agent.language === candidate.language && agent.folder === candidate.folder;
  if (search.error !== null) return !stored.some((agent) => agent.agentKey && here(agent));
  if (!keyed.some(here)) return true;
  const row = stored.find((agent) => !agent.agentKey && here(agent));
  if (!row) return false;
  const anchored = new Set(keyed.map((agent) => agent.agentKey));
  return (
    Object.keys(row.manual).length > 0 ||
    search.links.some(
      (link) =>
        link.codeAgentId === row.id && (link.source === "manual" || !anchored.has(link.agentKey)),
    )
  );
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
): Promise<KeySearch> {
  let traceKeys: TraceKeys;
  try {
    traceKeys = await deps.traceKeys(projectId);
  } catch (error) {
    log.warn(
      { project_id: projectId, err: error },
      "agent keys not read; agents found by folder only",
    );
    return { candidates: [], links: [], error: failure("agent keys not read", error) };
  }
  const { links } = traceKeys;
  // The keys of the agents found by key before stay searched while the traces are quiet: an
  // agent does not flip back to its folder when its key leaves the traces' window.
  const relations = [
    ...traceKeys.keys,
    ...[...new Set(stored.map((agent) => agent.agentKey ?? ""))]
      .filter((key) => key && !traceKeys.keys.some((k) => k.agentKey === key))
      .map((agentKey) => ({ agentKey, callers: [] })),
  ];
  // A key a person linked to another agent is their choice: no detected agent takes it. A person
  // who confirms a keyed agent's own key keeps that agent.
  const ownKey = new Map(stored.map((agent) => [agent.id, agent.agentKey ?? ""]));
  const manualKeys = new Set(
    links
      .filter((link) => link.source === "manual" && ownKey.get(link.codeAgentId) !== link.agentKey)
      .map((link) => link.agentKey),
  );
  const keys = searchableKeys(relations).filter((key) => !manualKeys.has(key.agentKey));
  if (keys.length === 0) return { candidates: [], links, error: null };
  if (!snapshot.readFiles) {
    return {
      candidates: [],
      links,
      error: "the code was not searched for agent keys: no download",
    };
  }
  const isProjectSource = projectSources(files);
  try {
    const sources = await snapshot.readFiles({
      keep: (path) => isProjectSource(path) && !isSecretPath(path) && !isFixturePath(path),
      maxFileBytes: SCAN_LIMITS.fileBytes,
      accept: (text) => keys.some((key) => text.includes(key.agentKey)),
    });
    for (const [path, text] of sources) known.set(path, text);
    const places = keyedPlaces(files, byFolder, sources);
    const eligible = new Map([...sources].filter(([path]) => places.eligible(path)));
    const anchors = findKeyAnchors(relations, eligible).filter((anchor) =>
      keys.some((key) => key.agentKey === anchor.agentKey),
    );
    return {
      candidates: anchors.flatMap((anchor) => places.candidate(anchor) ?? []),
      links,
      error: null,
    };
  } catch (error) {
    log.warn(
      { project_id: projectId, err: error },
      "agent keys not searched in the code; agents found by folder only",
    );
    return {
      candidates: [],
      links,
      error: failure("the code was not searched for agent keys", error),
    };
  }
}

/**
 * The model's facts of a candidate (null with no model or when its call fails, with the error),
 * and the facts the static rules read from the same files. `last` are the facts of its last model
 * call: an equal input takes them and calls no model.
 */
async function factsOf(
  candidate: Candidate,
  files: readonly TreeFile[],
  read: (path: string) => Promise<string | null>,
  at: { projectId: string; repositoryId: number },
  model: FactsModel | null,
  last: ModelFacts | null,
): Promise<{
  model: ModelFacts | null;
  reused: boolean;
  statics: AgentFacts;
  error: string | null;
}> {
  const imports = await importsOf(candidate, files, read);
  // With no model only the agent's own code is read, for the static rules.
  const paths = model
    ? contextPaths(candidate, files, imports)
    : [candidate.entryPoint, ...imports];
  const contents = await readAll(paths, read);
  const context = packContext([...contents].map(([path, content]) => ({ path, content })));
  // Only the agent's own code: a neighbor in the same app can be another agent.
  const own = new Set([candidate.entryPoint, ...imports]);
  const statics = STATIC_FRAMEWORKS.has(candidate.framework)
    ? staticFacts(context.filter((file) => own.has(file.path)))
    : NO_FACTS;
  if (!model) return { model: null, reused: false, statics, error: null };
  try {
    const input = { candidate, files: context };
    const fingerprint = model.fingerprint(input);
    if (last?.fingerprint === fingerprint) {
      return { model: last, reused: true, statics, error: null };
    }
    const facts = (await model.extract({ projectId: at.projectId, ...input })) ?? NO_FACTS;
    return { model: { fingerprint, facts }, reused: false, statics, error: null };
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
    return { model: null, reused: false, statics, error: failure("the model call failed", error) };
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
export function failure(what: string, error: unknown): string {
  return `${what}: ${reasonOf(error)}`;
}

/**
 * A short, fixed reason for a failure: never the error's own text, which can hold SQL, a
 * provider's JSON or a payload. The log keeps the whole error.
 */
function reasonOf(error: unknown): string {
  const { status, operation } = (error ?? {}) as { status?: unknown; operation?: unknown };
  if (typeof status === "number") return `HTTP ${status}`;
  if (typeof operation === "string") return `GitHub ${operation} failed`;
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  const known = KNOWN_REASONS.find(([pattern]) => pattern.test(text));
  if (known) return known[1];
  return error instanceof Error ? error.name : "unknown error";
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
