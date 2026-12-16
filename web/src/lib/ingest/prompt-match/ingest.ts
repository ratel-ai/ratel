import { promptMatchCandidates } from "@/lib/catalog/agent-config/queries";
import { RATEL_PROMPT } from "@/lib/ingest/otlp/constants";
import { systemTextOf } from "@/lib/ingest/otlp/prompt-text";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import {
  matchPrompt,
  type PreparedCandidates,
  type PromptCandidate,
  type PromptMatch,
  preparePromptCandidates,
} from "./match";

/**
 * The prompt version of each model call of a batch, inferred at ingest from its system text
 * (RTL-2303, ADR-0030), as span attributes: `ratel.prompt.inferred_name`, then
 * `ratel.prompt.inferred_version` (a published version) or `ratel.prompt.inferred_candidate` (a
 * candidate's id), and `ratel.prompt.match = text`. The text is compared and dropped: only the
 * result is stored, so it does not depend on the project's content settings.
 *
 * The cost has a bound: a batch without system text reads nothing, a project's prompts are read at
 * most once per `TTL_MS` (also when it has none), the matcher reads a bounded text, and a batch
 * compares each distinct system text once, at most `MAX_TEXTS_PER_BATCH` of them (a coding agent
 * sends the same long system text on each call). A span that
 * names its version through the SDK (`ratel.prompt.name`) is left as it is: the SDK wins.
 */

export type PromptMatchDeps = {
  /** The project's stored prompt texts: published versions and candidates. */
  load(projectId: string): Promise<PromptCandidate[]>;
  /** The clock, in milliseconds. */
  now?(): number;
};

/** The attributes to add, by span id. */
export type PromptMatches = ReadonlyMap<string, AttrMap>;

/** How long a project's prompts are kept before they are read again. */
export const TTL_MS = 60_000;
/** The distinct system texts one batch compares at most; the spans of the others get no match. */
export const MAX_TEXTS_PER_BATCH = 20;
/** The most projects kept: the oldest read goes first. */
const MAX_PROJECTS = 1_000;

export function createPromptMatch(deps: PromptMatchDeps) {
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { at: number; candidates: PreparedCandidates }>();

  async function candidatesOf(projectId: string): Promise<PreparedCandidates> {
    const hit = cache.get(projectId);
    if (hit && now() - hit.at < TTL_MS) return hit.candidates;
    const candidates = preparePromptCandidates(await deps.load(projectId));
    cache.delete(projectId);
    cache.set(projectId, { at: now(), candidates });
    if (cache.size > MAX_PROJECTS) cache.delete(cache.keys().next().value as string);
    return candidates;
  }

  return {
    async match(projectId: string, spans: readonly DecodedSpan[]): Promise<PromptMatches> {
      const out = new Map<string, AttrMap>();
      const texts: [string, string][] = [];
      for (const span of spans) {
        if (span.attributes[RATEL_PROMPT.name] !== undefined) continue;
        const text = systemOf(span);
        if (text) texts.push([span.spanId, text]);
      }
      if (texts.length === 0) return out;
      const candidates = await candidatesOf(projectId);
      if (candidates.length === 0) return out;
      const matched = new Map<string, PromptMatch | null>();
      for (const [spanId, text] of texts) {
        if (!matched.has(text)) {
          if (matched.size >= MAX_TEXTS_PER_BATCH) continue;
          matched.set(text, matchPrompt(text, candidates));
        }
        const match = matched.get(text);
        if (!match) continue;
        out.set(spanId, {
          [RATEL_PROMPT.inferredName]: match.name,
          ...(match.version === null
            ? { [RATEL_PROMPT.inferredCandidate]: match.candidateId }
            : { [RATEL_PROMPT.inferredVersion]: match.version }),
          [RATEL_PROMPT.match]: "text",
        });
      }
      return out;
    },
  };
}

/** The live matcher: the Catalog's prompts of the project. */
export const promptMatchIngest = createPromptMatch({
  load: (projectId) => promptMatchCandidates(projectId),
});

/** The system text of the span, or of one of its events (a details event, a joined log record). */
function systemOf(span: DecodedSpan): string | null {
  const own = systemTextOf(span.attributes);
  if (own) return own;
  for (const event of span.events) {
    const text = systemTextOf(event.attributes);
    if (text) return text;
  }
  return null;
}
