/**
 * Which prompt a failed run ran with (RTL-2303, ADR-0030). Pure.
 *
 * The version is resolved in this order, and the active prompt records the source that gave it:
 *
 * 1. `sdk`: the run's spans name the prompt and its version (`ratel.prompt.name`,
 *    `ratel.prompt.version`, set by the SDK on each agent-config read). A run that read the code's
 *    fallback (`ratel.prompt.source = fallback`) did not run the platform prompt: no active prompt.
 * 2. `text_match`: ingest found a stored version's text in the run's system text
 *    (`ratel.prompt.inferred_*`, `lib/ingest/prompt-match`). A match on a candidate is a run of a
 *    text that was never live: no active prompt.
 * 3. `live_at_time`: else the version is inferred, never verified:
 *    a. A run that names only its prompt: the version that was live at the run's time.
 *    b. The Catalog prompt named as the run's agent (`agent_key`): its version live at the run's time.
 *    c. A code agent with the run's agent key and exactly one prompt: that prompt, at the commit the
 *       detection read.
 *    d. A run of no known agent, in a project where exactly one Catalog prompt was live then: that one.
 *
 * Any other run has no active prompt, and it is left out: a proposal stands only on runs that
 * share the same prompt version.
 */

/** Where the version of a run's prompt comes from, from the strongest to the weakest. */
export type VersionSource = "sdk" | "text_match" | "live_at_time";

export const VERSION_SOURCES: readonly VersionSource[] = ["sdk", "text_match", "live_at_time"];

/** Each source in words, for the fix's evidence and its panel. */
export const VERSION_SOURCE_WORDS: Record<VersionSource, { short: string; long: string }> = {
  sdk: {
    short: "verified by the SDK",
    long: "Verified by the SDK: each run named this prompt version.",
  },
  text_match: {
    short: "matched by prompt text",
    long: "Matched by prompt text: the system text of the runs holds this version's text.",
  },
  live_at_time: {
    short: "inferred from the live version at run time",
    long: "Inferred from the live version at run time: the runs do not name their prompt version, and their text matched no stored version.",
  },
};

export type PromptRead = { name: string; version: number | null; source: string | null };

export type PromptMatchRef = { name: string; version: number | null; candidateId: string | null };

export type FailedRun = {
  traceId: string;
  at: Date;
  agentKey: string | null;
  /**
   * Each prompt the run read, as the SDK names it: one `ratel.prompt.read` span per read
   * (ratel-sdk #101), its `ratel.prompt.*` attributes read together. Empty without the SDK's spans.
   */
  prompts: readonly PromptRead[];
  /** Each stored version that ingest found in a span's system text (`ratel.prompt.inferred_*`). */
  matched: readonly PromptMatchRef[];
  /** The run's first error, as its failed span said it. */
  error: string;
};

export type TimelineVersion = {
  version: number;
  status: string;
  text: string;
  createdAt: Date;
};

export type CatalogPromptTimeline = {
  id: string;
  name: string;
  /** Its versions, oldest first. */
  timeline: readonly TimelineVersion[];
};

export type CodeAgentPrompts = {
  codeAgentId: string;
  agentKey: string;
  prompts: readonly { name: string; text: string }[];
  /** The commit the detection read: the version of its prompts. */
  version: string;
};

export type ActivePromptCatalog = {
  prompts: readonly CatalogPromptTimeline[];
  code: readonly CodeAgentPrompts[];
};

export type ActivePrompt =
  | {
      kind: "catalog";
      promptId: string;
      name: string;
      version: number;
      text: string;
      source: VersionSource;
    }
  | {
      kind: "code";
      codeAgentId: string;
      name: string;
      version: string;
      text: string;
      source: "live_at_time";
    };

/**
 * The active prompts of a run, each resolved on its own: a run that read two prompts ran both.
 * The SDK's reads first, then the text matches of ingest, then the one prompt inferred from the
 * run's time. Each prompt and version once.
 */
export function activePromptsOf(run: FailedRun, catalog: ActivePromptCatalog): ActivePrompt[] {
  const named = (name: string) => catalog.prompts.find((prompt) => prompt.name === name);
  if (run.prompts.length > 0) {
    return unique(
      run.prompts.flatMap((read) => {
        if (read.source === "fallback") return [];
        const prompt = named(read.name);
        if (!prompt) return [];
        if (read.version === null) {
          const live = liveCatalog(prompt, run.at);
          return live ? [live] : [];
        }
        const exact = prompt.timeline.find((entry) => entry.version === read.version);
        return exact ? [fromCatalog(prompt, exact, "sdk")] : [];
      }),
    );
  }
  if (run.matched.length > 0) {
    const found = run.matched.flatMap((match) => {
      if (match.version === null) return [];
      const prompt = named(match.name);
      const exact = prompt?.timeline.find((entry) => entry.version === match.version);
      return prompt && exact ? [fromCatalog(prompt, exact, "text_match")] : [];
    });
    // A run of a candidate's text ran no live version: it has no active prompt.
    if (found.length > 0 || run.matched.some((match) => match.version === null)) {
      return unique(found);
    }
  }
  const inferred = inferredPrompt(run, catalog);
  return inferred ? [inferred] : [];
}

/** The one prompt of a run that names none, inferred from its agent and its time. */
function inferredPrompt(run: FailedRun, catalog: ActivePromptCatalog): ActivePrompt | null {
  if (run.agentKey) {
    const named = catalog.prompts.find((prompt) => prompt.name === run.agentKey);
    if (named) return liveCatalog(named, run.at);
    const agent = catalog.code.find((entry) => entry.agentKey === run.agentKey);
    if (agent) {
      const [only, ...rest] = agent.prompts;
      if (!only || rest.length > 0) return null;
      return {
        kind: "code",
        codeAgentId: agent.codeAgentId,
        name: only.name,
        version: agent.version,
        text: only.text,
        source: "live_at_time",
      };
    }
    return null;
  }
  const live = catalog.prompts.flatMap((prompt) => {
    const version = liveVersionAt(prompt.timeline, run.at);
    return version ? [fromCatalog(prompt, version, "live_at_time")] : [];
  });
  return live.length === 1 ? live[0]! : null;
}

/** Each prompt and version once, in the order first read. */
function unique(prompts: readonly ActivePrompt[]): ActivePrompt[] {
  const seen = new Set<string>();
  return prompts.filter((prompt) => {
    const key = `${prompt.kind}:${prompt.kind === "catalog" ? prompt.promptId : prompt.codeAgentId}:${prompt.name}@${prompt.version}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The weakest of the sources of a group of runs: what the whole group can claim. */
export function weakestSource(sources: readonly VersionSource[]): VersionSource {
  let weakest: VersionSource = "sdk";
  for (const source of sources) {
    if (VERSION_SOURCES.indexOf(source) > VERSION_SOURCES.indexOf(weakest)) weakest = source;
  }
  return weakest;
}

/** The version live at a time: the last one written by then, when it was published. */
export function liveVersionAt(
  timeline: readonly TimelineVersion[],
  at: Date,
): TimelineVersion | null {
  let last: TimelineVersion | null = null;
  for (const entry of timeline) {
    if (entry.createdAt.getTime() > at.getTime()) break;
    last = entry;
  }
  return last?.status === "published" ? last : null;
}

function liveCatalog(prompt: CatalogPromptTimeline, at: Date): ActivePrompt | null {
  const version = liveVersionAt(prompt.timeline, at);
  return version ? fromCatalog(prompt, version, "live_at_time") : null;
}

function fromCatalog(
  prompt: CatalogPromptTimeline,
  version: TimelineVersion,
  source: VersionSource,
): ActivePrompt {
  return {
    kind: "catalog",
    promptId: prompt.id,
    name: prompt.name,
    version: version.version,
    text: version.text,
    source,
  };
}
