/**
 * The prompt behind the commits line's Fix (RAT-2218): the customer pastes it into their own coding
 * agent (Claude Code, Cursor…), which makes the app send the commit it was built from. Built from
 * what the project's traces send now. Pure.
 */

export type CommitPromptInput = {
  /** The traces of the last 7 days. */
  traces: number;
  /** Those with a commit, of any source. */
  committed: number;
  /** Those whose commit is only guessed from the time of a push. */
  guessed: number;
  /**
   * The newest trace with no commit: its service.version, or null when it sends none. Null when
   * every trace has a commit (then Ratel read no version to name).
   */
  uncommitted: { version: string | null } | null;
};

/** The prompt, or null when every trace has a sure commit and there is nothing to fix. */
export function commitPrompt(input: CommitPromptInput): string | null {
  const { traces, committed, guessed } = input;
  const missing = Math.max(0, traces - committed);
  if (traces === 0 || (missing === 0 && guessed === 0)) return null;
  return [
    "My app sends OpenTelemetry traces to Ratel, which ties each trace to the Git commit it ran.",
    shareLine(traces, missing, guessed),
    "",
    "What the traces without a sure commit send now:",
    versionLine(input.uncommitted),
    "- vcs.ref.head.revision: not sent",
    "",
    "Please make the app send the commit it was built from:",
    "1. At build or deploy time, read the commit SHA (`git rev-parse HEAD`, or the CI's variable, such as GITHUB_SHA).",
    '2. Set it as the OpenTelemetry resource attribute `vcs.ref.head.revision`: in the environment, OTEL_RESOURCE_ATTRIBUTES="vcs.ref.head.revision=<sha>" (append with a comma if the variable is already set), or in the Resource the OpenTelemetry SDK is set up with. For a desktop or mobile app, bake the SHA in at build time.',
    "3. Keep service.version as it is.",
    "4. Tell me where you set it, and how I can check that a new trace carries it.",
    "",
    "If the app can't send the SHA, the alternative is to tag each release in Git, with a tag that contains the same version as service.version (for example v1.2.3 for service.version 1.2.3), and push the tags.",
  ].join("\n");
}

/**
 * "74% of the traces of the last 7 days have no commit, and 26% have only a commit guessed from
 * the time of a push."
 */
function shareLine(traces: number, missing: number, guessed: number): string {
  const clauses: [number, string][] = [];
  if (missing > 0) clauses.push([missing, "have no commit"]);
  if (guessed > 0) clauses.push([guessed, "have only a commit guessed from the time of a push"]);
  const said = clauses.map(
    ([n, what], i) =>
      `${percent(n, traces)}%${i === 0 ? " of the traces of the last 7 days" : ""} ${what}`,
  );
  return `${said.join(", and ")}.`;
}

function versionLine(uncommitted: CommitPromptInput["uncommitted"]): string {
  if (uncommitted?.version) return `- service.version = ${uncommitted.version}`;
  if (uncommitted) return "- service.version: not sent";
  return "- service.version: not known";
}

/** A share in whole percents that never rounds to 0% or 100% when it is not: 199 of 200 is 99%. */
export function percent(part: number, whole: number): number {
  if (part <= 0 || whole <= 0) return 0;
  if (part >= whole) return 100;
  return Math.min(99, Math.max(1, Math.round((part / whole) * 100)));
}
