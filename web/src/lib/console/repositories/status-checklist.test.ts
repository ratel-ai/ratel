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

function words(text: string): number {
  return text.trim().split(/\s+/).length;
}

/** Every line a test makes keeps the lean shape: one line when it works, one short sentence when not. */
function assertLean(one: ChecklistLine) {
  if (one.state === "ok") {
    assert.equal(one.detail, null, `${one.id}: a line that works has no sentence`);
    if (one.fact !== null) {
      assert.ok(words(one.fact) <= 6, `${one.id}: fact "${one.fact}" is too long`);
      assert.doesNotMatch(one.fact, /\.$/, `${one.id}: a fact is not a sentence`);
    }
    assert.equal(one.action, null, `${one.id}: a line that works asks for nothing`);
    return;
  }
  assert.equal(one.fact, null, `${one.id}: only a line that works has a fact`);
  assert.ok(one.detail, `${one.id}: a line that does not work says why`);
  assert.ok(words(one.detail) < 12, `${one.id}: "${one.detail}" is over 11 words`);
  assert.equal((one.detail.match(/[.!?](\s|$)/g) ?? []).length, 1, `${one.id}: one sentence`);
}

/** Inputs that cover each branch of each line. */
function everyShape(): ChecklistInput[] {
  return [
    working(),
    { ...working(), installation: null },
    { ...working(), installation: { account: "acme", reachable: false } },
    withCounts({ lastEvent: null }),
    withCounts({ lastEvent: { type: "pull_request", at: "2026-11-01T12:00:00Z" } }),
    { ...working(), detection: { state: "running" }, agents: [] },
    { ...working(), detection: { state: "done", sha: SHA, found: 0, at: "x" }, agents: [] },
    { ...working(), detection: { state: "failed", at: "x" }, agents: [] },
    { ...working(), detection: { state: "failed", at: "x" } },
    { ...working(), detection: { state: "skipped", reason: "repository not installed", at: "x" } },
    {
      ...working(),
      detection: { state: "skipped", reason: "repository not installed", at: "x" },
      agents: [],
    },
    { ...working(), agents: [agent(null)], agentKeys: 0 },
    { ...working(), agents: [agent("support-bot"), agent(null)] },
    { ...working(), agents: [agent(null)] },
    withCounts({ traces: 0, withCommit: {} }),
    withCounts({ traces: 10_000, capped: true, withCommit: { attribute: 10_000 } }),
    withCounts({ withCommit: { release_tag: 150 }, uncommitted: { version: "1.4.2" } }),
    withCounts({ withCommit: { inferred: 200 } }),
    withCounts({ withCommit: {}, uncommitted: { version: null } }),
    withCounts({ withCommit: { inferred: 597 }, traces: 2_337, uncommitted: BELUGA }),
    withCounts({ evals: 0 }),
    { ...working(), versions: 0 },
    withCounts({ latestCheck: null }),
    withCounts({
      latestCheck: { pullRequest: 13, headSha: SHA, state: "failed", reason: "no run started" },
    }),
    { ...working(), counts: null },
  ];
}

const BELUGA = { version: "0.6.2+mac.3.12.0" };

test("the lines come in the order of the setup", () => {
  assert.deepEqual(
    statusChecklist(working()).map((one) => one.id),
    ["github", "events", "agents", "traces", "commits", "checks"],
  );
  assert.ok(statusChecklist(working()).every((one) => one.state === "ok"));
});

test("a line that works is one line: its mark, its title, at most a tiny fact", () => {
  for (const input of everyShape()) for (const one of statusChecklist(input)) assertLean(one);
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
    assertLean(one);
  }
});

test("GitHub connected: the installation answers, else Manage on GitHub or the connection", () => {
  assert.deepEqual(line(working(), "github"), {
    id: "github",
    label: "GitHub connected",
    state: "ok",
    detail: null,
    fact: "acme",
    hint: null,
    action: null,
  });
  const unreachable = line(
    { ...working(), installation: { account: "acme", reachable: false } },
    "github",
  );
  assert.equal(unreachable.state, "missing");
  assert.equal(unreachable.detail, "GitHub doesn't answer for acme.");
  assert.match(unreachable.hint ?? "", /suspended or removed/);
  assert.deepEqual(unreachable.action, { label: "Manage on GitHub", href: LINKS.manageGitHub });
  const gone = line({ ...working(), installation: null }, "github");
  assert.equal(gone.state, "missing");
  assert.equal(gone.detail, "No installation covers this repository.");
  assert.deepEqual(gone.action, { label: "Open connection", href: LINKS.connection });
});

test("GitHub events: the last event and when, or why none came", () => {
  const ok = line(working(), "events");
  assert.equal(ok.state, "ok");
  assert.equal(ok.fact, "push, 2 hours ago");
  const none = line(withCounts({ lastEvent: null }), "events");
  assert.equal(none.state, "missing");
  assert.equal(none.detail, "No event yet: push a commit.");
  assert.match(none.hint ?? "", /check the App's webhook/);
  assert.deepEqual(none.action, { label: "Manage on GitHub", href: LINKS.manageGitHub });
  const old = line(
    withCounts({ lastEvent: { type: "pull_request", at: "2026-11-01T12:00:00Z" } }),
    "events",
  );
  assert.equal(old.state, "partial");
  assert.equal(old.detail, "Last event 40 days ago: push a commit to check.");
});

test("agents found: busy while Ratel reads, Find agents when it found none", () => {
  assert.deepEqual(line(working(), "agents"), {
    id: "agents",
    label: "Agents found",
    state: "ok",
    detail: null,
    fact: "1 agent at abcdef0",
    hint: null,
    action: null,
  });
  const busy = line({ ...working(), detection: { state: "running" }, agents: [] }, "agents");
  assert.equal(busy.state, "waiting");
  assert.equal(busy.detail, "Ratel is reading the code.");
  assert.equal(busy.action, null);
  const none = line(
    { ...working(), detection: { state: "done", sha: SHA, found: 0, at: "x" }, agents: [] },
    "agents",
  );
  assert.equal(none.state, "missing");
  assert.equal(none.detail, "No agent in abcdef0.");
  assert.match(none.hint ?? "", /imports an agent framework/);
  assert.deepEqual(none.action, { label: "Find agents", run: "find-agents" });
  const failed = line(
    { ...working(), detection: { state: "failed", at: "x" }, agents: [] },
    "agents",
  );
  assert.equal(failed.state, "missing");
  assert.equal(failed.detail, "Ratel couldn't read the code.");
  assert.deepEqual(failed.action, { label: "Find agents", run: "find-agents" });
});

test("agents found from an earlier read, with the last read failed: partly, and Find agents", () => {
  const stale = line({ ...working(), detection: { state: "failed", at: "x" } }, "agents");
  assert.equal(stale.state, "partial");
  assert.equal(stale.detail, "1 agent found; the last read failed.");
  assert.deepEqual(stale.action, { label: "Find agents", run: "find-agents" });
  const skipped = line(
    { ...working(), detection: { state: "skipped", reason: "repository not installed", at: "x" } },
    "agents",
  );
  assert.equal(skipped.state, "partial");
  assert.equal(skipped.detail, "1 agent found; the last read didn't run.");
  assert.equal(skipped.hint, "The last read didn't run: repository not installed.");
  const problem = "1 agent has no model, prompts or tools: the model call failed: 529";
  const partly = line(
    { ...working(), detection: { state: "done", sha: SHA, found: 1, at: "x", problem } },
    "agents",
  );
  assert.equal(partly.state, "partial");
  assert.equal(partly.detail, "1 agent found; the last read was not complete.");
  assert.match(partly.hint ?? "", /the model call failed: 529/);
});

test("agents found does not count the agents the code no longer has", () => {
  const gone = line({ ...working(), agents: [agent("support-bot", "missing")] }, "agents");
  assert.equal(gone.state, "missing");
});

test("agents linked: keys, links and the traces of 7 days", () => {
  const ok = line(working(), "traces");
  assert.equal(ok.label, "Agents linked");
  assert.equal(ok.fact, "200 traces / 7 d");
  assert.equal(
    line(withCounts({ traces: 10_000, capped: true }), "traces").fact,
    "10,000+ traces / 7 d",
  );
  const noAgents = line({ ...working(), agents: [] }, "traces");
  assert.equal(noAgents.state, "waiting");
  assert.equal(noAgents.detail, "Needs agents found first.");
  const noKeys = line({ ...working(), agents: [agent(null)], agentKeys: 0 }, "traces");
  assert.equal(noKeys.state, "missing");
  assert.equal(noKeys.detail, "No trace names an agent yet.");
  assert.deepEqual(noKeys.action, { label: "How to send traces", href: LINKS.tracesDocs });
  const unlinked = line({ ...working(), agents: [agent("support-bot"), agent(null)] }, "traces");
  assert.equal(unlinked.state, "partial");
  assert.equal(unlinked.detail, "1 of 2 agents has no key: choose it below.");
  const allUnlinked = line({ ...working(), agents: [agent(null)] }, "traces");
  assert.equal(allUnlinked.state, "missing");
  const quiet = line(withCounts({ traces: 0, withCommit: {} }), "traces");
  assert.equal(quiet.state, "missing");
  assert.equal(quiet.detail, "No trace in 7 days.");
  assert.equal(
    quiet.hint,
    "The linked agent key (support-bot) sent no trace in 7 days. Check that the agent runs and sends traces.",
  );
});

test("traces with a commit: the percent, and each source in the tooltip", () => {
  assert.deepEqual(line(working(), "commits"), {
    id: "commits",
    label: "Traces with a commit",
    state: "ok",
    detail: null,
    fact: "100%",
    hint: "150 sent by the SDK, 50 from release tags.",
    action: null,
  });
  assert.equal(
    line(withCounts({ withCommit: { deployment: 100, manual: 1, image_tag: 99 } }), "commits").hint,
    "100 from GitHub deployments, 1 set by hand, 99 image_tag.",
    "a source this page does not know shows as it is",
  );
  const noTraces = line(withCounts({ traces: 0, withCommit: {} }), "commits");
  assert.equal(noTraces.state, "waiting");
  assert.equal(noTraces.detail, "Needs traces of a linked agent first.");
});

/** The prompt of the commits line's Fix, or null when it has none. */
function prompt(one: ChecklistLine): string | null {
  return one.action && "prompt" in one.action ? one.action.prompt : null;
}

// The project shapes of the RAT-2202 report, each as the checklist sees it.

test("shape A, a deploy that sends vcs.ref.head.revision: every trace has a sure commit, no prompt", () => {
  const a = line(withCounts({ withCommit: { attribute: 200 }, uncommitted: null }), "commits");
  assert.equal(a.state, "ok");
  assert.equal(a.hint, "200 sent by the SDK.");
  assert.equal(prompt(a), null);
});

test("shape B, a versioned service with an untagged release: Fix opens a prompt with its version", () => {
  const b = line(
    withCounts({ withCommit: { release_tag: 150 }, uncommitted: { version: "1.4.2" } }),
    "commits",
  );
  assert.equal(b.state, "partial");
  assert.equal(b.detail, "75% have a commit.");
  assert.match(
    b.hint ?? "",
    /service\.version 1\.4\.2, but no release tag of the repository matches it/,
  );
  assert.equal(b.action?.label, "Fix");
  assert.ok(b.action && "docs" in b.action && b.action.docs === LINKS.commitDocs);
  const text = prompt(b) ?? "";
  assert.match(text, /vcs\.ref\.head\.revision/);
  assert.match(text, /OTEL_RESOURCE_ATTRIBUTES/);
  assert.match(text, /service\.version = 1\.4\.2/);
  assert.match(text, /25% of the traces of the last 7 days have no commit/);
  assert.match(text, /tag/);
});

test("shape C with deployments: commits from GitHub deployments are sure, not guesses", () => {
  const deployed = line(
    withCounts({ withCommit: { deployment: 200 }, uncommitted: null }),
    "commits",
  );
  assert.equal(deployed.state, "ok");
  assert.match(deployed.hint ?? "", /from GitHub deployments/);
  assert.equal(prompt(deployed), null);
});

test("shape C, an unversioned service: commits are guessed from time", () => {
  const guessedAll = line(
    withCounts({ withCommit: { inferred: 200 }, uncommitted: null }),
    "commits",
  );
  assert.equal(guessedAll.state, "partial", "a guess is not a sure commit");
  assert.equal(guessedAll.detail, "100% have a commit (from time).");
  assert.match(
    prompt(guessedAll) ?? "",
    /^100% of the traces of the last 7 days have only a commit guessed from the time of a push\.$/m,
  );
  const none = line(withCounts({ withCommit: {}, uncommitted: { version: null } }), "commits");
  assert.equal(none.state, "missing");
  assert.equal(none.detail, "No trace has a commit.");
  assert.match(none.hint ?? "", /No version or commit in your traces/);
  assert.match(prompt(none) ?? "", /service\.version: not sent/);
});

test("shape D, a desktop app with no tag for its version: the commit is unknown, never a guess", () => {
  const d = line(withCounts({ withCommit: {}, uncommitted: { version: "v0.9.1" } }), "commits");
  assert.equal(d.state, "missing");
  assert.match(
    d.hint ?? "",
    /service\.version v0\.9\.1, but no release tag of the repository matches it/,
  );
  assert.doesNotMatch(d.hint ?? "", /guessed/);
  assert.match(prompt(d) ?? "", /service\.version = v0\.9\.1/);
});

test("Beluga: a desktop version with 26% guessed from time, Fix with a prompt for the revision", () => {
  const beluga = line(
    withCounts({ traces: 2_337, withCommit: { inferred: 597 }, uncommitted: BELUGA }),
    "commits",
  );
  assert.equal(beluga.state, "partial");
  assert.equal(beluga.detail, "26% have a commit (from time).");
  const text = prompt(beluga) ?? "";
  assert.match(text, /service\.version = 0\.6\.2\+mac\.3\.12\.0/);
  assert.match(text, /OTEL_RESOURCE_ATTRIBUTES="vcs\.ref\.head\.revision=/);
  assert.match(text, /Keep service\.version/);
  assert.match(text, /74% of the traces of the last 7 days have no commit/);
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
  assert.equal(e.fact, "200 traces / 7 d");
  assert.equal(e.hint, "3 agents linked.");
  const quiet = line(
    { ...withCounts({ traces: 0, withCommit: {} }), agents: [agent("a"), agent("b")] },
    "traces",
  );
  assert.match(quiet.hint ?? "", /^The linked agent keys \(a, b\) sent no trace in 7 days/);
});

test("shape F, a voice agent with no tools: linked by its key, the checklist asks for no tools", () => {
  const f = statusChecklist({ ...working(), agents: [agent("voice-concierge")] });
  assert.ok(f.every((one) => one.state === "ok"));
  assert.ok(f.every((one) => !/tool/i.test(`${one.detail} ${one.fact} ${one.hint}`)));
});

test("pull request checks: needs evals, needs a version, then the last check", () => {
  assert.deepEqual(line(working(), "checks"), {
    id: "checks",
    label: "Pull request checks",
    state: "ok",
    detail: null,
    fact: "#12 done",
    hint: null,
    action: null,
  });
  const noEvals = line(withCounts({ evals: 0 }), "checks");
  assert.equal(noEvals.state, "missing");
  assert.equal(noEvals.detail, "Needs an eval.");
  assert.deepEqual(noEvals.action, { label: "Create an eval", href: LINKS.evals });
  const noVersion = line({ ...working(), versions: 0 }, "checks");
  assert.equal(noVersion.state, "missing");
  assert.equal(noVersion.detail, "Needs a built version.");
  assert.deepEqual(noVersion.action, { label: "Build a version", href: LINKS.sandboxes });
  const noAgents = line({ ...working(), agents: [] }, "checks");
  assert.equal(noAgents.state, "waiting");
  const first = line(withCounts({ latestCheck: null }), "checks");
  assert.equal(first.state, "waiting");
  assert.equal(first.detail, "Waits for the next pull request.");
  const failed = line(
    withCounts({
      latestCheck: { pullRequest: 13, headSha: SHA, state: "failed", reason: "no run started" },
    }),
    "checks",
  );
  assert.equal(failed.state, "missing");
  assert.equal(failed.detail, "#13 failed.");
  assert.equal(failed.hint, "Last check: #13 at abcdef0, failed: no run started.");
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
  assert.equal(skipped.fact, "#14 skipped");
  assert.equal(skipped.hint, "Last check: #14 at abcdef0, skipped: the change touches no eval.");
});

test("counts that could not be read say so instead of a false ✗", () => {
  const input = { ...working(), counts: null };
  for (const id of ["events", "traces", "commits", "checks"] as const) {
    const one = line(input, id);
    assert.equal(one.state, "unknown", id);
    assert.equal(one.detail, "Couldn't read the counts.");
    assert.equal(one.hint, "Reload the page to try again.");
  }
  assert.equal(line(input, "github").state, "ok");
  assert.equal(line(input, "agents").state, "ok");
});
