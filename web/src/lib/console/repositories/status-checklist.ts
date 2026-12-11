/**
 * The status checklist of one linked repository on Settings > Repositories (RAT-2205): what of the
 * GitHub integration works, from real counts, and for each line that does not, one action or a
 * short reason. Pure: the page reads the counts (`views/repositories/status`) and passes them in.
 */

import type { DetectionStatus } from "@/lib/views/repositories/code-agents/status";
import type { RepositoryCounts } from "@/lib/views/repositories/status/counts";
import { agentsFoundLine, detectionLine, plural } from "./page-model";

export type { RepositoryCounts };

/** `ok` ✓, `partial` some of it, `missing` ✗, `waiting` an earlier line first, `unknown` not read. */
export type ChecklistState = "ok" | "partial" | "missing" | "waiting" | "unknown";

/** A link to follow, or `Find agents`, which the pane runs itself. */
export type ChecklistAction =
  | { label: string; href: string }
  | { label: string; run: "find-agents" };

export type ChecklistLine = {
  id: "github" | "events" | "agents" | "traces" | "commits" | "checks";
  label: string;
  state: ChecklistState;
  detail: string;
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

const UNREAD = "Ratel couldn't read the counts. Reload the page to try again.";

/** What each `trace_commits.source` is called; a source not named here shows as it is. */
const SOURCE_WORDS: Record<string, string> = {
  attribute: "sent by the SDK",
  release_tag: "from release tags",
  deployment: "from GitHub deployments",
  inferred: "guessed from time",
  manual: "set by hand",
};

/** The checklist lines, in the order of the setup. */
export function statusChecklist(input: ChecklistInput): ChecklistLine[] {
  const agents = input.agents.filter((agent) => agent.status !== "missing");
  return [
    githubLine(input),
    eventsLine(input),
    agentsLine(input, agents),
    tracesLine(input, agents),
    commitsLine(input, agents),
    checksLine(input, agents),
  ];
}

type Agents = ChecklistInput["agents"];

function githubLine({ installation, links }: ChecklistInput): ChecklistLine {
  const base = { id: "github", label: "GitHub connected" } as const;
  if (!installation) {
    return {
      ...base,
      state: "missing",
      detail:
        "The project has no GitHub installation that covers this repository. Install the App on it again, or unlink it.",
      action: { label: "Open GitHub connection", href: links.connection },
    };
  }
  if (!installation.reachable) {
    return {
      ...base,
      state: "missing",
      detail: `GitHub doesn't answer for the installation on ${installation.account}: it may be suspended or removed.`,
      action: links.manageGitHub ? { label: "Manage on GitHub", href: links.manageGitHub } : null,
    };
  }
  return {
    ...base,
    state: "ok",
    detail: `Through the installation on ${installation.account}.`,
    action: null,
  };
}

function eventsLine({ counts, links, now }: ChecklistInput): ChecklistLine {
  const base = { id: "events", label: "GitHub events received" } as const;
  if (!counts) return { ...base, state: "unknown", detail: UNREAD, action: null };
  const manage = links.manageGitHub
    ? { label: "Manage on GitHub", href: links.manageGitHub }
    : null;
  if (!counts.lastEvent) {
    return {
      ...base,
      state: "missing",
      detail:
        "GitHub sent no event for this repository yet. It sends one on each push, pull request and deployment: push a commit, and if none arrives, check the App's webhook on GitHub.",
      action: manage,
    };
  }
  const ageMs = now.getTime() - Date.parse(counts.lastEvent.at);
  const last = `Last event: ${counts.lastEvent.type}, ${ago(ageMs)}.`;
  if (ageMs > STALE_EVENT_DAYS * DAY_MS) {
    return {
      ...base,
      state: "partial",
      detail: `${last} Push a commit to check that events still arrive.`,
      action: manage,
    };
  }
  return { ...base, state: "ok", detail: last, action: null };
}

function agentsLine(input: ChecklistInput, agents: Agents): ChecklistLine {
  const base = { id: "agents", label: "Agents found" } as const;
  const line = detectionLine(input.detection, agents);
  if (line.busy) return { ...base, state: "waiting", detail: line.text, action: null };
  const find = { label: "Find agents", run: "find-agents" } as const;
  if (agents.length > 0) {
    // Agents of an earlier read: the line says the last one did not end well.
    const found = agentsFoundLine(agents);
    if (input.detection?.state === "failed") {
      return {
        ...base,
        state: "partial",
        detail: `${found} The last read failed: click Find agents to read the code again.`,
        action: find,
      };
    }
    if (input.detection?.state === "skipped") {
      return {
        ...base,
        state: "partial",
        detail: `${found} The last read didn't run: ${input.detection.reason}.`,
        action: find,
      };
    }
    return { ...base, state: "ok", detail: line.text, action: null };
  }
  return {
    ...base,
    state: "missing",
    detail: line.text,
    action: find,
  };
}

function tracesLine(input: ChecklistInput, agents: Agents): ChecklistLine {
  const base = { id: "traces", label: "Agents linked to traces" } as const;
  if (agents.length === 0) return { ...base, ...needs("Needs agents found first.") };
  if (input.agentKeys === 0) {
    return {
      ...base,
      state: "missing",
      detail:
        "No trace of the last 30 days names an agent, so Ratel has no agent key to link. Send traces with the SDK and give each agent a name.",
      action: { label: "How to send traces", href: input.links.tracesDocs },
    };
  }
  if (!input.counts) return { ...base, state: "unknown", detail: UNREAD, action: null };
  const keys = [...new Set(agents.flatMap((agent) => (agent.link ? [agent.link.agentKey] : [])))];
  const unlinked = agents.filter((agent) => !agent.link).length;
  const choose = `${unlinked} of ${plural(agents.length, "agent")} ${unlinked === 1 ? "has" : "have"} no agent key. Choose ${unlinked === 1 ? "its key" : "their keys"} below, from the agent keys of your traces.`;
  if (keys.length === 0) return { ...base, state: "missing", detail: choose, action: null };
  if (input.counts.traces === 0) {
    const named = `${keys.length === 1 ? "The linked agent key" : "The linked agent keys"} (${keys.join(", ")})`;
    return {
      ...base,
      state: "missing",
      detail: `${named} sent no trace in 7 days. Check that the agent runs and sends traces.`,
      action: null,
    };
  }
  const linked = `${plural(agents.length - unlinked, "agent")} linked · ${traceCount(input.counts)} in 7 days.`;
  if (unlinked > 0) return { ...base, state: "partial", detail: choose, action: null };
  return { ...base, state: "ok", detail: linked, action: null };
}

function commitsLine(input: ChecklistInput, agents: Agents): ChecklistLine {
  const base = { id: "commits", label: "Traces with a commit" } as const;
  if (agents.length === 0) return { ...base, ...needs("Needs agents found first.") };
  if (!input.counts) return { ...base, state: "unknown", detail: UNREAD, action: null };
  const { traces, withCommit } = input.counts;
  if (traces === 0) return { ...base, ...needs("Needs traces of a linked agent first.") };
  const sources = Object.entries(withCommit).filter(([, n]) => n > 0);
  const committed = sources.reduce((sum, [, n]) => sum + n, 0);
  const guessed = withCommit.inferred ?? 0;
  const action = { label: "How to send the commit", href: input.links.commitDocs };
  const fix = commitFix(input.counts.uncommitted);
  if (committed === 0) {
    return {
      ...base,
      state: "missing",
      detail: `None of ${traceCount(input.counts)} has a commit. ${fix}`,
      action,
    };
  }
  const bySource = sources.map(([source, n]) => `${n} ${SOURCE_WORDS[source] ?? source}`);
  // 100% only when every trace has one: 199 of 200 shows 99%.
  const percent = committed >= traces ? 100 : Math.min(99, Math.round((committed / traces) * 100));
  const share = `${percent}% of ${traceCount(input.counts)}: ${bySource.join(", ")}.`;
  // A guess from time is a commit, but not a sure one: the line says how to make it exact.
  if (committed < traces || guessed > 0) {
    return { ...base, state: "partial", detail: `${share} ${fix}`, action };
  }
  return { ...base, state: "ok", detail: share, action: null };
}

const SEND_REVISION =
  "send vcs.ref.head.revision (for example OTEL_RESOURCE_ATTRIBUTES=vcs.ref.head.revision=$GIT_SHA)";

/**
 * The fix for the traces with no sure commit, by what they send (RAT-2202 shapes): a version with
 * no tag (B, D) has an unknown commit until the release is tagged; no version (C) leaves the GitHub
 * deployment before each trace (source `deployment`), else a guess from the time of a push.
 */
function commitFix(uncommitted: RepositoryCounts["uncommitted"]): string {
  const version = uncommitted?.version;
  if (version) {
    const tag = `v${version.replace(/^v/i, "")}`;
    return `Your traces send service.version ${version}, but the repository has no tag ${tag}, so their commit is unknown: tag your releases ${tag}, or ${SEND_REVISION}.`;
  }
  if (uncommitted) {
    return `No version or commit in your traces: their commit comes from the GitHub deployment before each trace, else it is guessed from the time of a push. Tag your releases and send service.version, or ${SEND_REVISION}.`;
  }
  // The share already counts the guesses.
  return `For sure commits, tag your releases and send service.version, or ${SEND_REVISION}.`;
}

/** A check in one of these states says the setup works, even when it ran nothing. */
const WORKING_CHECK_STATES = ["done", "running", "waiting_image", "skipped"];

function checksLine(input: ChecklistInput, agents: Agents): ChecklistLine {
  const base = { id: "checks", label: "Pull request checks" } as const;
  if (agents.length === 0) return { ...base, ...needs("Needs agents found first.") };
  if (!input.counts) return { ...base, state: "unknown", detail: UNREAD, action: null };
  if (input.counts.evals === 0) {
    return {
      ...base,
      state: "missing",
      detail:
        "Needs evals: a check runs the project's evals on the version before and after a pull request. Create one from your traces.",
      action: { label: "Create an eval", href: input.links.evals },
    };
  }
  if (input.versions === 0) {
    return {
      ...base,
      state: "missing",
      detail:
        "Needs a version: a check runs the evals on built versions of the agent. Build its sandbox first.",
      action: { label: "Build a version", href: input.links.sandboxes },
    };
  }
  const check = input.counts.latestCheck;
  if (!check) {
    return {
      ...base,
      ...needs(
        "No pull request checked yet. Ratel checks the next pull request that changes an agent.",
      ),
    };
  }
  const reason = check.reason ? `: ${check.reason}` : "";
  const detail = `Last check: #${check.pullRequest} at ${check.headSha.slice(0, 7)}, ${check.state.replace("_", " ")}${reason}.`;
  const state = WORKING_CHECK_STATES.includes(check.state) ? "ok" : "missing";
  return { ...base, state, detail, action: null };
}

function needs(detail: string): Pick<ChecklistLine, "state" | "detail" | "action"> {
  return { state: "waiting", detail, action: null };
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
