/**
 * Which prompt a failed run ran with (RTL-2303). Pure.
 *
 * The traces do not record the prompt version yet. When a run's spans carry
 * `ratel.prompt.name` and `ratel.prompt.version` (a future SDK sets them on each agent-config
 * read), that version is the active one and it is `verified`. Else the active prompt is inferred,
 * and it is never verified:
 *
 * 1. A run that names only its prompt: the version that was live at the run's time.
 * 2. The Catalog prompt named as the run's agent (`agent_key`): its version live at the run's time.
 * 3. A code agent with the run's agent key and exactly one prompt: that prompt, at the commit the
 *    detection read.
 * 4. A run of no known agent, in a project where exactly one Catalog prompt was live then: that one.
 *
 * Any other run has no active prompt, and it is left out: a proposal stands only on runs that
 * share the same prompt version. A run that read the code's fallback (`source = fallback`) did not
 * run the platform prompt.
 */

export type FailedRun = {
  traceId: string;
  at: Date;
  agentKey: string | null;
  /** The prompt the run's spans name (`ratel.prompt.*`), when the SDK set it. */
  prompt: { name: string; version: number | null; source: string | null } | null;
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
      verified: boolean;
    }
  | {
      kind: "code";
      codeAgentId: string;
      name: string;
      version: string;
      text: string;
      verified: false;
    };

export function activePromptOf(run: FailedRun, catalog: ActivePromptCatalog): ActivePrompt | null {
  if (run.prompt) {
    if (run.prompt.source === "fallback") return null;
    const named = catalog.prompts.find((prompt) => prompt.name === run.prompt?.name);
    if (!named) return null;
    if (run.prompt.version !== null) {
      const exact = named.timeline.find((entry) => entry.version === run.prompt?.version);
      return exact ? fromCatalog(named, exact, true) : null;
    }
    return liveCatalog(named, run.at);
  }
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
        verified: false,
      };
    }
    return null;
  }
  const live = catalog.prompts.flatMap((prompt) => {
    const version = liveVersionAt(prompt.timeline, run.at);
    return version ? [fromCatalog(prompt, version, false)] : [];
  });
  return live.length === 1 ? live[0]! : null;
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
  return version ? fromCatalog(prompt, version, false) : null;
}

function fromCatalog(
  prompt: CatalogPromptTimeline,
  version: TimelineVersion,
  verified: boolean,
): ActivePrompt {
  return {
    kind: "catalog",
    promptId: prompt.id,
    name: prompt.name,
    version: version.version,
    text: version.text,
    verified,
  };
}
