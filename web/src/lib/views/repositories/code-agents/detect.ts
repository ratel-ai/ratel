import type { RepositorySnapshot } from "../github/read";
import { type Candidate, filesToScan, findCandidates, type TreeFile } from "./domain/candidates";
import { contextPaths, packContext } from "./domain/context";
import type { AgentFacts } from "./domain/facts";
import { type DetectedAgent, planDetection } from "./domain/merge";
import { basename, isSecretPath } from "./domain/paths";
import type { CodeAgentStore, FactsModel } from "./ports";

/**
 * Detects the agents of a linked repository at one commit and stores them: the static rules find
 * each candidate, then the model (one call per candidate, when the deployment has one) fills its
 * name, model, prompts and tools from at most 40 files and 200 KiB, never a secret file. A field
 * the customer fixed stays; an agent no longer found becomes `missing`.
 */

export type DetectDeps = {
  /** Null when the deployment has no model: the agents keep their static facts only. */
  model: FactsModel | null;
  store: CodeAgentStore;
  now(): Date;
};

export type DetectResult = {
  sha: string;
  /** The agents found, by folder. */
  found: string[];
  /** The agents with static facts only: no model, or its call failed. */
  staticOnly: string[];
  missing: number;
  /** The candidates past {@link MAX_CANDIDATES}, not detected. */
  skipped: number;
};

/** How many files are read from GitHub at once. */
const READ_CONCURRENCY = 8;
/** The most agents one detection reads, one model call each. */
export const MAX_CANDIDATES = 10;
/** How many model calls run at once. */
const MODEL_CONCURRENCY = 4;

const NO_FACTS: AgentFacts = { name: null, model: null, prompts: [], tools: [] };

export async function detectCodeAgents(
  input: { projectId: string; repositoryId: number; snapshot: RepositorySnapshot },
  deps: DetectDeps,
): Promise<DetectResult> {
  const { projectId, repositoryId, snapshot } = input;
  const files: TreeFile[] = snapshot.tree
    .filter((entry) => entry.type === "file")
    .map(({ path, size }) => ({ path, size }));
  const read = cachedReader(snapshot);
  const scanned = await readAll(filesToScan(files), read);
  const found = findCandidates(files, scanned);
  // Each candidate is a model call the customer pays for, and the job must end well inside the
  // reaper's window: past the cap, the rest wait for a correction of the repository's layout.
  const candidates = found.slice(0, MAX_CANDIDATES);

  const facts = await mapLimit(candidates, MODEL_CONCURRENCY, (candidate) =>
    factsOf(candidate, files, read, projectId, deps.model),
  );
  const detected: DetectedAgent[] = candidates.map((candidate, i) => {
    const agentFacts = facts[i];
    return {
      folder: candidate.folder,
      language: candidate.language,
      status: agentFacts ? "detected" : "static",
      fields: {
        name: agentFacts?.name ?? defaultName(candidate, snapshot.fullName),
        entryPoint: candidate.entryPoint,
        framework: candidate.framework,
        model: agentFacts?.model ?? null,
        prompts: agentFacts?.prompts ?? [],
        tools: agentFacts?.tools ?? [],
        dockerfilePath: candidate.dockerfilePath,
        configPath: candidate.configPath,
      },
    };
  });

  const plan = planDetection(await deps.store.list(projectId, repositoryId), detected);
  const now = deps.now();
  await deps.store.save({ projectId, repositoryId, sha: snapshot.sha, now }, plan.save);
  // A cut tree or a capped list does not show every agent: none is marked missing then.
  const complete = !snapshot.truncated && found.length <= MAX_CANDIDATES;
  const missing = complete ? plan.missing : [];
  await deps.store.markMissing(missing, { sha: snapshot.sha, now });
  return {
    sha: snapshot.sha,
    found: detected.map((agent) => agent.folder),
    staticOnly: detected.filter((agent) => agent.status === "static").map((a) => a.folder),
    missing: missing.length,
    skipped: found.length - candidates.length,
  };
}

/** The model's facts of a candidate, or null with no model or when its call fails. */
async function factsOf(
  candidate: Candidate,
  files: readonly TreeFile[],
  read: (path: string) => Promise<string | null>,
  projectId: string,
  model: FactsModel | null,
): Promise<AgentFacts | null> {
  if (!model) return null;
  const contents = await readAll(contextPaths(candidate, files), read);
  const context = packContext([...contents].map(([path, content]) => ({ path, content })));
  try {
    return (await model.extract({ projectId, candidate, files: context })) ?? NO_FACTS;
  } catch {
    // The call is recorded where it is made; the agent keeps its static facts.
    return null;
  }
}

/** The repository's last name part for an agent at the root, else the folder's last part. */
function defaultName(candidate: Candidate, fullName: string): string {
  return basename(candidate.folder || fullName);
}

/** Reads each file once, and never a secret file. */
function cachedReader(snapshot: RepositorySnapshot): (path: string) => Promise<string | null> {
  const cache = new Map<string, Promise<string | null>>();
  return (path) => {
    if (isSecretPath(path)) return Promise.resolve(null);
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
