/**
 * The status checklist of one linked repository on Settings > Repositories (RAT-2205): what of the
 * GitHub integration works, from real counts. Lean (RAT-2218): a line that works is one line, a line
 * that does not is one short sentence and one action, the rest is in a tooltip. Pure: the page reads
 * the counts (`views/repositories/status`) and passes them in.
 */

import type { DetectionStatus } from "@/lib/views/repositories/code-agents/status";
import type { RepositoryCounts } from "@/lib/views/repositories/status/counts";
import { commitPrompt, percent } from "./commit-prompt";
import { detectionLine, plural } from "./page-model";

export type { RepositoryCounts };

/** `ok` ✓, `partial` some of it, `missing` ✗, `waiting` an earlier line first, `unknown` not read. */
export type ChecklistState = "ok" | "partial" | "missing" | "waiting" | "unknown";

/**
 * A link to follow; `Find agents`, which the pane runs itself; or `Fix`, which opens a dialog with
 * a prompt to copy into the customer's coding agent, and the docs as a secondary link.
 */
export type ChecklistAction =
  | { label: string; href: string }
  | { label: string; run: "find-agents" }
  | { label: string; prompt: string; docs: string };

/**
 * One line, lean (RAT-2218): a line that works is its mark, its label and at most a tiny `fact` on
 * the same line; a line that does not is one short `detail` sentence and its action. The longer
 * explanation, for either, is the `hint` of a tooltip.
 */
export type ChecklistLine = {
  id: "github" | "events" | "agents" | "traces" | "commits" | "checks";
  label: string;
  state: ChecklistState;
  /** One short sentence when the line does not work; null when it does. */
  detail: string | null;
  /** A few words after the label of a line that works ("push, 2 hours ago"); else null. */
  fact: string | null;
  /** The longer explanation, in a tooltip. */
  hint: string | null;
  action: ChecklistAction | null;
};

export type ChecklistInput = {
  now: Date;
  /** The repository's installation, or null when the project has none for it. */
  installation: { account: string; reachable: boolean } | null;
  detection: DetectionStatus | null;
  /** The repository's code agents, with the agent key each is linked to. */
  agents: readonly {
    detectedAtSha: string;
    detectedAt: string;
    status: string;
    link: { agentKey: string } | null;
  }[];
  /** How many agent keys the project's spans of the last 30 days carry. */
  agentKeys: number;
  /** Null when the counts could not be read. */
  counts: RepositoryCounts | null;
  /** The repository's agents with a ready sandbox version. */
  versions: number;
  links: {
    manageGitHub: string | null;
    connection: string;
    tracesDocs: string;
    commitDocs: string;
    evals: string;
    sandboxes: string;
  };
};

/** Past this age, the last GitHub event asks for a push to check that events still arrive. */
const STALE_EVENT_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;

const UNREAD = {
  state: "unknown",
  detail: "Couldn't read the counts.",
  fact: null,
  hint: "Reload the page to try again.",
  action: null,
} as const;

/** What each `trace_commits.source` is called; a source not named here shows as it is. */
const SOURCE_WORDS: Record<string, string> = {
  attribute: "sent by the SDK",
  release_tag: "from release tags",
  deployment: "from GitHub deployments",
  inferred: "guessed from time",
  manual: "set by hand",
};

type Body = Omit<ChecklistLine, "id" | "label">;

/** A line that works: no sentence, no action, at most a tiny fact. */
function ok(fact: string | null, hint: string | null = null): Body {
  return { state: "ok", detail: null, fact, hint, action: null };
}

/** A line that does not work: one short sentence, a tooltip, an action. */
function notOk(
  state: Exclude<ChecklistState, "ok">,
  detail: string,
  hint: string | null = null,
  action: ChecklistAction | null = null,
): Body {
  return { state, detail, fact: null, hint, action };
}

/** The checklist lines, in the order of the setup. */
export function statusChecklist(input: ChecklistInput): ChecklistLine[] {
  const agents = input.agents.filter((agent) => agent.status !== "missing");
  return [
    { id: "github", label: "GitHub connected", ...githubLine(input) },
    { id: "events", label: "GitHub events received", ...eventsLine(input) },
    { id: "agents", label: "Agents found", ...agentsLine(input, agents) },
    { id: "traces", label: "Agents linked", ...tracesLine(input, agents) },
    { id: "commits", label: "Traces with a commit", ...commitsLine(input, agents) },
    { id: "checks", label: "Pull request checks", ...checksLine(input, agents) },
  ];
}

type Agents = ChecklistInput["agents"];

function githubLine({ installation, links }: ChecklistInput): Body {
  if (!installation) {
    return notOk(
      "missing",
      "No installation covers this repository.",
      "Install the GitHub App on it again, or unlink it.",
      { label: "Open connection", href: links.connection },
    );
  }
  if (!installation.reachable) {
    return notOk(
      "missing",
      `GitHub doesn't answer for ${installation.account}.`,
      `The installation on ${installation.account} may be suspended or removed.`,
      links.manageGitHub ? { label: "Manage on GitHub", href: links.manageGitHub } : null,
    );
  }
  return ok(installation.account);
}

function eventsLine({ counts, links, now }: ChecklistInput): Body {
  if (!counts) return UNREAD;
  const manage = links.manageGitHub
    ? { label: "Manage on GitHub", href: links.manageGitHub }
    : null;
  if (!counts.lastEvent) {
    return notOk(
      "missing",
      "No event yet: push a commit.",
      "GitHub sends an event on each push, pull request and deployment. If none arrives after a push, check the App's webhook on GitHub.",
      manage,
    );
  }
  const ageMs = now.getTime() - Date.parse(counts.lastEvent.at);
  const last = `${counts.lastEvent.type}, ${ago(ageMs)}`;
  if (ageMs > STALE_EVENT_DAYS * DAY_MS) {
    return notOk(
      "partial",
      `Last event ${ago(ageMs)}: push a commit to check.`,
      `Last event: ${last}. Push a commit to check that events still arrive.`,
      manage,
    );
  }
  return ok(last);
}

function agentsLine(input: ChecklistInput, agents: Agents): Body {
  const line = detectionLine(input.detection, agents);
  if (line.busy) return notOk("waiting", "Ratel is reading the code.", line.text);
  const find = { label: "Find agents", run: "find-agents" } as const;
  const state = input.detection?.state;
  if (agents.length > 0) {
    // Agents of an earlier read: the line says the last one did not end well.
    const found = `${plural(agents.length, "agent")} found`;
    if (state === "failed") {
      return notOk("partial", `${found}; the last read failed.`, line.text, find);
    }
    if (input.detection?.state === "skipped") {
      const why = `The last read didn't run: ${input.detection.reason}.`;
      return notOk("partial", `${found}; the last read didn't run.`, why, find);
    }
    if (input.detection?.state === "done" && input.detection.problem) {
      return notOk("partial", `${found}; the last read was not complete.`, line.text, find);
    }
    return ok(`${plural(agents.length, "agent")} at ${newestSha(agents)}`);
  }
  if (input.detection?.state === "done") {
    return notOk("missing", `No agent in ${input.detection.sha.slice(0, 7)}.`, line.text, find);
  }
  if (state === "failed") return notOk("missing", "Ratel couldn't read the code.", null, find);
  if (state === "skipped") return notOk("missing", "Ratel didn't read the code.", line.text, find);
  return notOk(
    "missing",
    "No agents found yet.",
    "Ratel reads the code after a link: reload in a minute or two.",
    find,
  );
}

function newestSha(agents: Agents): string {
  const newest = [...agents].sort((a, b) => b.detectedAt.localeCompare(a.detectedAt))[0];
  return newest?.detectedAtSha.slice(0, 7) ?? "";
}

function tracesLine(input: ChecklistInput, agents: Agents): Body {
  if (agents.length === 0) return notOk("waiting", "Needs agents found first.");
  if (input.agentKeys === 0) {
    return notOk(
      "missing",
      "No trace names an agent yet.",
      "No trace of the last 30 days names an agent, so Ratel has no agent key to link. Send traces with the SDK and give each agent a name.",
      { label: "How to send traces", href: input.links.tracesDocs },
    );
  }
  if (!input.counts) return UNREAD;
  const keys = [...new Set(agents.flatMap((agent) => (agent.link ? [agent.link.agentKey] : [])))];
  const unlinked = agents.filter((agent) => !agent.link).length;
  const choose = `${unlinked} of ${plural(agents.length, "agent")} ${unlinked === 1 ? "has" : "have"} no key: choose ${unlinked === 1 ? "it" : "them"} below.`;
  const why = "Choose each key from the agent keys of your traces.";
  if (keys.length === 0) return notOk("missing", choose, why);
  if (input.counts.traces === 0) {
    const named = `${keys.length === 1 ? "The linked agent key" : "The linked agent keys"} (${keys.join(", ")})`;
    return notOk(
      "missing",
      "No trace in 7 days.",
      `${named} sent no trace in 7 days. Check that the agent runs and sends traces.`,
    );
  }
  if (unlinked > 0) return notOk("partial", choose, why);
  return ok(`${traceCount(input.counts)} / 7 d`, `${plural(agents.length, "agent")} linked.`);
}

function commitsLine(input: ChecklistInput, agents: Agents): Body {
  if (agents.length === 0) return notOk("waiting", "Needs agents found first.");
  if (!input.counts) return UNREAD;
  const { traces, withCommit, uncommitted } = input.counts;
  if (traces === 0) return notOk("waiting", "Needs traces of a linked agent first.");
  const sources = Object.entries(withCommit).filter(([, n]) => n > 0);
  const committed = sources.reduce((sum, [, n]) => sum + n, 0);
  const guessed = withCommit.inferred ?? 0;
  const bySource = `${sources.map(([source, n]) => `${n.toLocaleString("en-US")} ${SOURCE_WORDS[source] ?? source}`).join(", ")}.`;
  const prompt = commitPrompt({ traces, committed, guessed, uncommitted });
  // A guess from time is a commit, but not a sure one: the line offers the fix for it too.
  if (!prompt) return ok(`${percent(committed, traces)}%`, bySource);
  const fix = { label: "Fix", prompt, docs: input.links.commitDocs };
  const explain = commitFix(uncommitted);
  if (committed === 0) return notOk("missing", "No trace has a commit.", explain, fix);
  const share = percent(committed, traces);
  const fromTime =
    guessed === 0
      ? ""
      : guessed >= committed
        ? " (from time)"
        : ` (${percent(guessed, traces)}% from time)`;
  return notOk(
    "partial",
    `${share}% have a commit${fromTime}.`,
    `${share}% of ${traceCount(input.counts)}: ${bySource} ${explain}`,
    fix,
  );
}

const SEND_REVISION =
  "send vcs.ref.head.revision (for example OTEL_RESOURCE_ATTRIBUTES=vcs.ref.head.revision=$GIT_SHA)";

/**
 * Why the traces have no sure commit, by what they send (RAT-2202 shapes), for the tooltip: a
 * version with no tag (B, D) has an unknown commit until the release is tagged; no version (C)
 * leaves the GitHub deployment before each trace (source `deployment`), else a guess from the time
 * of a push.
 */
function commitFix(uncommitted: RepositoryCounts["uncommitted"]): string {
  const version = uncommitted?.version;
  if (version) {
    return `Your traces send service.version ${version}, but no release tag of the repository matches it, so their commit is unknown: tag your releases, or ${SEND_REVISION}.`;
  }
  if (uncommitted) {
    return `No version or commit in your traces: their commit comes from the GitHub deployment before each trace, else it is guessed from the time of a push. Tag your releases and send service.version, or ${SEND_REVISION}.`;
  }
  return `For sure commits, tag your releases and send service.version, or ${SEND_REVISION}.`;
}

/** A check in one of these states says the setup works, even when it ran nothing. */
const WORKING_CHECK_STATES = ["done", "running", "waiting_image", "skipped"];

function checksLine(input: ChecklistInput, agents: Agents): Body {
  if (agents.length === 0) return notOk("waiting", "Needs agents found first.");
  if (!input.counts) return UNREAD;
  if (input.counts.evals === 0) {
    return notOk(
      "missing",
      "Needs an eval.",
      "A check runs the project's evals on the version before and after a pull request. Create one from your traces.",
      { label: "Create an eval", href: input.links.evals },
    );
  }
  if (input.versions === 0) {
    return notOk(
      "missing",
      "Needs a built version.",
      "A check runs the evals on built versions of the agent. Build its sandbox first.",
      { label: "Build a version", href: input.links.sandboxes },
    );
  }
  const check = input.counts.latestCheck;
  if (!check) {
    return notOk(
      "waiting",
      "Waits for the next pull request.",
      "Ratel checks the next pull request that changes an agent.",
    );
  }
  const said = check.state.replace("_", " ");
  const reason = check.reason ? `: ${check.reason}` : "";
  const hint = `Last check: #${check.pullRequest} at ${check.headSha.slice(0, 7)}, ${said}${reason}.`;
  const fact = `#${check.pullRequest} ${said}`;
  if (WORKING_CHECK_STATES.includes(check.state)) return ok(fact, check.reason ? hint : null);
  return notOk("missing", `${fact}.`, hint);
}

/** "200 traces", "10,000+ traces" at the cap. */
function traceCount(counts: Pick<RepositoryCounts, "traces" | "capped">): string {
  const n = counts.traces.toLocaleString("en-US");
  return counts.capped ? `${n}+ traces` : plural(counts.traces, "trace").replace(/^\d+/, n);
}

/** "5 minutes ago", "2 hours ago", "40 days ago". */
function ago(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${plural(hours, "hour")} ago`;
  return `${plural(Math.floor(hours / 24), "day")} ago`;
}
