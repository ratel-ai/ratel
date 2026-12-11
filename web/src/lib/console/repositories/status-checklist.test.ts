import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ChecklistInput,
  type ChecklistLine,
  type RepositoryCounts,
  statusChecklist,
} from "./status-checklist";

const NOW = new Date("2026-12-11T12:00:00Z");
const SHA = "abcdef0123456789abcdef0123456789abcdef01";
const LINKS = {
  manageGitHub: "https://github.com/settings/installations/7",
  connection: "?view=connection",
  tracesDocs: "https://docs.example/traces",
  commitDocs: "https://docs.example/commit",
  evals: "/project/p/evals",
  sandboxes: "/project/p/sandboxes",
};

function agent(key: string | null, status = "active") {
  return {
    detectedAtSha: SHA,
    detectedAt: "2026-12-10T00:00:00Z",
    status,
    link: key ? { agentKey: key } : null,
  };
}

const COUNTS: RepositoryCounts = {
  traces: 200,
  capped: false,
  withCommit: { attribute: 150, release_tag: 50 },
  uncommitted: null,
  lastEvent: { type: "push", at: "2026-12-11T10:00:00Z" },
  evals: 2,
  latestCheck: { pullRequest: 12, headSha: SHA, state: "done", reason: null },
};

/** A repository where everything works; each test breaks one part. */
function working(): ChecklistInput {
  return {
    now: NOW,
    installation: { account: "acme", reachable: true },
    detection: { state: "done", sha: SHA, found: 1, at: "2026-12-10T00:00:00Z" },
    agents: [agent("support-bot")],
    agentKeys: 3,
    counts: COUNTS,
    versions: 1,
    links: LINKS,
  };
}

/** {@link working} with some counts changed. */
function withCounts(over: Partial<RepositoryCounts>): ChecklistInput {
  return { ...working(), counts: { ...COUNTS, ...over } };
}

function line(input: ChecklistInput, id: ChecklistLine["id"]): ChecklistLine {
  const found = statusChecklist(input).find((one) => one.id === id);
  assert.ok(found, `no line ${id}`);
  return found;
}

test("the lines come in the order of the setup", () => {
  assert.deepEqual(
    statusChecklist(working()).map((one) => one.id),
    ["github", "events", "agents", "traces", "commits", "checks"],
  );
  assert.ok(statusChecklist(working()).every((one) => one.state === "ok"));
});

test("every line that is not ok has a fix or an explanation", () => {
  const broken: ChecklistInput = {
    ...working(),
    installation: null,
    detection: null,
    agents: [],
    agentKeys: 0,
    counts: {
      traces: 0,
      capped: false,
      withCommit: {},
      uncommitted: null,
      lastEvent: null,
      evals: 0,
      latestCheck: null,
    },
    versions: 0,
  };
  for (const one of statusChecklist(broken)) {
    assert.notEqual(one.state, "ok", one.id);
    assert.ok(one.detail.length > 0, one.id);
  }
});

test("GitHub connected: the installation answers, else Manage on GitHub or the connection", () => {
  assert.deepEqual(line(working(), "github"), {
    id: "github",
    label: "GitHub connected",
    state: "ok",
    detail: "Through the installation on acme.",
    action: null,
  });
  const unreachable = line(
    { ...working(), installation: { account: "acme", reachable: false } },
    "github",
  );
  assert.equal(unreachable.state, "missing");
  assert.match(unreachable.detail, /GitHub doesn't answer for the installation on acme/);
  assert.deepEqual(unreachable.action, { label: "Manage on GitHub", href: LINKS.manageGitHub });
  const gone = line({ ...working(), installation: null }, "github");
  assert.equal(gone.state, "missing");
  assert.deepEqual(gone.action, { label: "Open GitHub connection", href: LINKS.connection });
});

test("GitHub events: the last event and when, or why none came", () => {
  const ok = line(working(), "events");
  assert.equal(ok.state, "ok");
  assert.equal(ok.detail, "Last event: push, 2 hours ago.");
  const none = line(withCounts({ lastEvent: null }), "events");
  assert.equal(none.state, "missing");
  assert.match(none.detail, /GitHub sent no event for this repository yet/);
  assert.deepEqual(none.action, { label: "Manage on GitHub", href: LINKS.manageGitHub });
  const old = line(
    withCounts({ lastEvent: { type: "pull_request", at: "2026-11-01T12:00:00Z" } }),
    "events",
  );
  assert.equal(old.state, "partial");
  assert.equal(
    old.detail,
    "Last event: pull_request, 40 days ago. Push a commit to check that events still arrive.",
  );
});

test("agents found: busy while Ratel reads, Find agents when it found none", () => {
  assert.deepEqual(line(working(), "agents"), {
    id: "agents",
    label: "Agents found",
    state: "ok",
    detail: "1 agent found at abcdef0.",
    action: null,
  });
  const busy = line({ ...working(), detection: { state: "running" }, agents: [] }, "agents");
  assert.equal(busy.state, "waiting");
  assert.equal(busy.action, null);
  const none = line(
    { ...working(), detection: { state: "done", sha: SHA, found: 0, at: "x" }, agents: [] },
    "agents",
  );
  assert.equal(none.state, "missing");
  assert.match(none.detail, /found no agent/);
  assert.deepEqual(none.action, { label: "Find agents", run: "find-agents" });
  const failed = line(
    { ...working(), detection: { state: "failed", at: "x" }, agents: [] },
    "agents",
  );
  assert.equal(failed.state, "missing");
  assert.deepEqual(failed.action, { label: "Find agents", run: "find-agents" });
});

test("agents found from an earlier read, with the last read failed: partly, and Find agents", () => {
  const stale = line({ ...working(), detection: { state: "failed", at: "x" } }, "agents");
  assert.equal(stale.state, "partial");
  assert.equal(
    stale.detail,
    "1 agent found at abcdef0. The last read failed: click Find agents to read the code again.",
  );
  assert.deepEqual(stale.action, { label: "Find agents", run: "find-agents" });
  const skipped = line(
    { ...working(), detection: { state: "skipped", reason: "repository not installed", at: "x" } },
    "agents",
  );
  assert.equal(skipped.state, "partial");
  assert.equal(
    skipped.detail,
    "1 agent found at abcdef0. The last read didn't run: repository not installed.",
  );
});

test("agents found does not count the agents the code no longer has", () => {
  const gone = line({ ...working(), agents: [agent("support-bot", "missing")] }, "agents");
  assert.equal(gone.state, "missing");
});

test("agents linked to traces: keys, links and the traces of 7 days", () => {
  assert.equal(line(working(), "traces").detail, "1 agent linked · 200 traces in 7 days.");
  assert.equal(
    line(withCounts({ traces: 10_000, capped: true }), "traces").detail,
    "1 agent linked · 10,000+ traces in 7 days.",
  );
  const noAgents = line({ ...working(), agents: [] }, "traces");
  assert.equal(noAgents.state, "waiting");
  assert.equal(noAgents.detail, "Needs agents found first.");
  const noKeys = line({ ...working(), agents: [agent(null)], agentKeys: 0 }, "traces");
  assert.equal(noKeys.state, "missing");
  assert.match(noKeys.detail, /No trace of the last 30 days names an agent/);
  assert.deepEqual(noKeys.action, { label: "How to send traces", href: LINKS.tracesDocs });
  const unlinked = line({ ...working(), agents: [agent("support-bot"), agent(null)] }, "traces");
  assert.equal(unlinked.state, "partial");
  assert.match(unlinked.detail, /^1 of 2 agents has no agent key\. Choose its key below/);
  const allUnlinked = line({ ...working(), agents: [agent(null)] }, "traces");
  assert.equal(allUnlinked.state, "missing");
  const quiet = line(withCounts({ traces: 0, withCommit: {} }), "traces");
  assert.equal(quiet.state, "missing");
  assert.equal(
    quiet.detail,
    "The linked agent key (support-bot) sent no trace in 7 days. Check that the agent runs and sends traces.",
  );
});

test("traces with a commit: the percent and each source, by name", () => {
  assert.deepEqual(line(working(), "commits"), {
    id: "commits",
    label: "Traces with a commit",
    state: "ok",
    detail: "100% of 200 traces: 150 sent by the SDK, 50 from release tags.",
    action: null,
  });
  assert.equal(
    line(withCounts({ withCommit: { deployment: 100, manual: 1, image_tag: 99 } }), "commits")
      .detail,
    "100% of 200 traces: 100 from GitHub deployments, 1 set by hand, 99 image_tag.",
    "a source this page does not know shows as it is",
  );
  const noTraces = line(withCounts({ traces: 0, withCommit: {} }), "commits");
  assert.equal(noTraces.state, "waiting");
  assert.equal(noTraces.detail, "Needs traces of a linked agent first.");
});

// The project shapes of the RAT-2202 report, each as the checklist sees it.

test("shape A, a deploy that sends vcs.ref.head.revision: every trace has a sure commit", () => {
  const a = line(withCounts({ withCommit: { attribute: 200 }, uncommitted: null }), "commits");
  assert.equal(a.state, "ok");
  assert.equal(a.detail, "100% of 200 traces: 200 sent by the SDK.");
});

test("shape B, a versioned service with an untagged release: tag it, or send the revision", () => {
  const b = line(
    withCounts({ withCommit: { release_tag: 150 }, uncommitted: { version: "1.4.2" } }),
    "commits",
  );
  assert.equal(b.state, "partial");
  assert.equal(
    b.detail,
    "75% of 200 traces: 150 from release tags. Your traces send service.version 1.4.2, but the repository has no tag v1.4.2, so their commit is unknown: tag your releases v1.4.2, or send vcs.ref.head.revision (for example OTEL_RESOURCE_ATTRIBUTES=vcs.ref.head.revision=$GIT_SHA).",
  );
  assert.deepEqual(b.action, { label: "How to send the commit", href: LINKS.commitDocs });
});

test("shape C with deployments: commits from GitHub deployments are sure, not guesses", () => {
  const deployed = line(
    withCounts({ withCommit: { deployment: 200 }, uncommitted: null }),
    "commits",
  );
  assert.notEqual(deployed.state, "partial");
  assert.match(deployed.detail, /from GitHub deployments/);
});

test("shape C, an unversioned service: commits are guessed from time", () => {
  const guessedAll = line(
    withCounts({ withCommit: { inferred: 200 }, uncommitted: null }),
    "commits",
  );
  assert.equal(guessedAll.state, "partial", "a guess is not a sure commit");
  assert.equal(
    guessedAll.detail,
    "100% of 200 traces: 200 guessed from time. For sure commits, tag your releases and send service.version, or send vcs.ref.head.revision (for example OTEL_RESOURCE_ATTRIBUTES=vcs.ref.head.revision=$GIT_SHA).",
  );
  const none = line(withCounts({ withCommit: {}, uncommitted: { version: null } }), "commits");
  assert.equal(none.state, "missing");
  assert.match(
    none.detail,
    /^None of 200 traces has a commit\. No version or commit in your traces: their commit comes from the GitHub deployment before each trace, else it is guessed from the time of a push/,
  );
});

test("shape D, a desktop app with no tag for its version: the commit is unknown, never a guess", () => {
  const d = line(withCounts({ withCommit: {}, uncommitted: { version: "v0.9.1" } }), "commits");
  assert.equal(d.state, "missing");
  assert.match(
    d.detail,
    /service\.version v0\.9\.1, but the repository has no tag v0\.9\.1, so their commit is unknown: tag your releases v0\.9\.1/,
  );
  assert.doesNotMatch(d.detail, /guessed/);
});

test("shape E, sub-agents under one code agent: each linked agent counts, the traces once", () => {
  const e = line(
    {
      ...working(),
      agents: [agent("orchestrator"), agent("researcher"), agent("writer")],
    },
    "traces",
  );
  assert.equal(e.state, "ok");
  assert.equal(e.detail, "3 agents linked · 200 traces in 7 days.");
  const quiet = line(
    { ...withCounts({ traces: 0, withCommit: {} }), agents: [agent("a"), agent("b")] },
    "traces",
  );
  assert.match(quiet.detail, /^The linked agent keys \(a, b\) sent no trace in 7 days/);
});

test("shape F, a voice agent with no tools: linked by its key, the checklist asks for no tools", () => {
  const f = statusChecklist({ ...working(), agents: [agent("voice-concierge")] });
  assert.ok(f.every((one) => one.state === "ok"));
  assert.ok(f.every((one) => !/tool/i.test(one.detail)));
});

test("pull request checks: needs evals, needs a version, then the last check", () => {
  assert.deepEqual(line(working(), "checks"), {
    id: "checks",
    label: "Pull request checks",
    state: "ok",
    detail: "Last check: #12 at abcdef0, done.",
    action: null,
  });
  const noEvals = line(withCounts({ evals: 0 }), "checks");
  assert.equal(noEvals.state, "missing");
  assert.match(noEvals.detail, /^Needs evals/);
  assert.deepEqual(noEvals.action, { label: "Create an eval", href: LINKS.evals });
  const noVersion = line({ ...working(), versions: 0 }, "checks");
  assert.equal(noVersion.state, "missing");
  assert.match(noVersion.detail, /^Needs a version/);
  assert.deepEqual(noVersion.action, { label: "Build a version", href: LINKS.sandboxes });
  const noAgents = line({ ...working(), agents: [] }, "checks");
  assert.equal(noAgents.state, "waiting");
  const first = line(withCounts({ latestCheck: null }), "checks");
  assert.equal(first.state, "waiting");
  assert.match(first.detail, /next pull request/);
  const failed = line(
    withCounts({
      latestCheck: { pullRequest: 13, headSha: SHA, state: "failed", reason: "no run started" },
    }),
    "checks",
  );
  assert.equal(failed.state, "missing");
  assert.equal(failed.detail, "Last check: #13 at abcdef0, failed: no run started.");
  const skipped = line(
    withCounts({
      latestCheck: {
        pullRequest: 14,
        headSha: SHA,
        state: "skipped",
        reason: "the change touches no eval",
      },
    }),
    "checks",
  );
  assert.equal(skipped.state, "ok");
  assert.equal(skipped.detail, "Last check: #14 at abcdef0, skipped: the change touches no eval.");
});

test("counts that could not be read say so instead of a false ✗", () => {
  const input = { ...working(), counts: null };
  for (const id of ["events", "traces", "commits", "checks"] as const) {
    const one = line(input, id);
    assert.equal(one.state, "unknown", id);
    assert.equal(one.detail, "Ratel couldn't read the counts. Reload the page to try again.");
  }
  assert.equal(line(input, "github").state, "ok");
  assert.equal(line(input, "agents").state, "ok");
});
