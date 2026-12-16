import { type ActivePrompt, type FailedRun, type VersionSource, weakestSource } from "./active";

/**
 * Failed runs grouped by the exact prompt version they ran with and by their failure pattern
 * (RTL-2303). Pure. A run that read several prompts counts in the group of each. A proposal is drafted from one group only, so its evidence always shares one
 * prompt version.
 */

export type FailureGroup = {
  prompt: ActivePrompt;
  pattern: string;
  /** Every run of the group. */
  count: number;
  /** The newest runs, up to the sample cap. */
  traceIds: string[];
  /** Distinct errors as the runs said them, up to the sample cap. */
  errors: string[];
  /** Where the group's version comes from: the weakest source of its runs (`active.ts`). */
  source: VersionSource;
};

const MAX_PATTERN = 160;

/** The error without what changes from run to run: ids, quoted text and numbers. */
export function failurePattern(error: string): string {
  const pattern = error
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>")
    .replace(/\b[0-9a-f]{16,}\b/g, "<id>")
    .replace(/"[^"]*"|'[^']*'/g, "<text>")
    .replace(/\d+(\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
  if (!pattern) return "the run failed";
  return pattern.length > MAX_PATTERN ? pattern.slice(0, MAX_PATTERN) : pattern;
}

export function groupFailures(
  runs: readonly FailedRun[],
  resolve: (run: FailedRun) => readonly ActivePrompt[],
  options: { minRuns: number; sample?: number },
): FailureGroup[] {
  const sample = options.sample ?? 20;
  const groups = new Map<string, FailureGroup>();
  const newestFirst = [...runs].sort((a, b) => b.at.getTime() - a.at.getTime());
  for (const run of newestFirst) {
    // A run that read several prompts counts in the group of each.
    for (const prompt of resolve(run)) addRun(groups, run, prompt, sample);
  }
  return [...groups.values()]
    .filter((group) => group.count >= options.minRuns)
    .map((group) => ({
      ...group,
      prompt: { ...group.prompt, source: group.source } as ActivePrompt,
    }))
    .sort((a, b) => b.count - a.count);
}

function addRun(
  groups: Map<string, FailureGroup>,
  run: FailedRun,
  prompt: ActivePrompt,
  sample: number,
): void {
  const pattern = failurePattern(run.error);
  const key = `${promptKey(prompt)}@${prompt.version}|${pattern}`;
  const group = groups.get(key) ?? {
    prompt,
    pattern,
    count: 0,
    traceIds: [],
    errors: [],
    source: prompt.source,
  };
  group.count += 1;
  group.source = weakestSource([group.source, prompt.source]);
  if (group.traceIds.length < sample) group.traceIds.push(run.traceId);
  const error = run.error.trim();
  if (error && group.errors.length < sample && !group.errors.includes(error))
    group.errors.push(error);
  groups.set(key, group);
}

/** The prompt a proposal targets, whatever its version: `catalog:<id>` or `code:<agent>:<name>`. */
export function promptKey(prompt: ActivePrompt): string {
  return prompt.kind === "catalog"
    ? `catalog:${prompt.promptId}`
    : `code:${prompt.codeAgentId}:${prompt.name}`;
}
