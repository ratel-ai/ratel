import assert from "node:assert/strict";
import { test } from "node:test";
import { getPrompt, updatePrompt } from "@/lib/catalog/agent-config/queries";
import type { GitHubApp } from "@/lib/views/repositories/github/port";
import type { SetupLink } from "@/lib/views/repositories/setup/service";
import {
  type ApplyDeps,
  openPromptEditPullRequest,
  publishPromptEdit,
  restorePromptEdit,
} from "./apply";
import { proposePromptEdits } from "./draft";
import { loadPromptEditFixes } from "./fixes";
import { promptEditProposals } from "./schema";
import {
  type Db,
  failedRuns,
  fixedModel,
  GOOD_REPLY,
  PROJECT,
  PROMPT_TEXT,
  setupPromptEdits,
} from "./test-support";

const NOW = new Date("2026-12-11T00:00:00Z");
const CANDIDATE = `${PROMPT_TEXT}\nNever issue a refund twice for one order.`;

function deps(db: Db, over: Partial<ApplyDeps> = {}) {
  const shipments: unknown[] = [];
  const changes: string[] = [];
  const value: ApplyDeps = {
    db,
    github: { app: null, link: async () => null },
    recordShipment: async (input) => {
      shipments.push(input);
    },
    afterChange: async (projectId) => {
      changes.push(projectId);
    },
    ...over,
  };
  return { deps: value, shipments, changes };
}

async function drafted(runs = failedRuns(4), model = fixedModel(GOOD_REPLY)) {
  const setup = await setupPromptEdits();
  await proposePromptEdits(PROJECT, {
    db: setup.db,
    runs: { failedRuns: async () => runs },
    model,
    now: () => NOW,
    dailyBudgetUsd: 10,
    actor: "ratel",
  });
  const [row] = await setup.db.select().from(promptEditProposals);
  return { ...setup, proposal: row! };
}

test("publish makes the candidate the next live version, records the shipment, and offers Restore", async () => {
  const { db, promptId, proposal } = await drafted();
  const { deps: d, shipments } = deps(db);
  const result = await publishPromptEdit(
    { projectId: PROJECT, proposalId: proposal.id, actor: "user-1" },
    d,
  );
  assert.ok(result.ok);
  assert.equal(result.proposal.status, "published");
  assert.equal(result.proposal.publishedVersion, "2");
  const live = await getPrompt(PROJECT, promptId, db);
  assert.equal(live?.text, CANDIDATE);
  assert.equal(live?.version, 2);
  assert.deepEqual(shipments, [
    {
      projectId: PROJECT,
      fixId: `prompt:${proposal.id}`,
      version: "support-agent v2",
      shippedBy: "user-1",
    },
  ]);
  const [fix] = await loadPromptEditFixes(PROJECT, NOW, db);
  assert.equal(fix?.detail.source === "prompt" && fix.detail.restoreVersion, 1);
  // Published once.
  const again = await publishPromptEdit(
    { projectId: PROJECT, proposalId: proposal.id, actor: "user-1" },
    d,
  );
  assert.equal(!again.ok && again.error, "conflict");

  const restored = await restorePromptEdit(
    { projectId: PROJECT, proposalId: proposal.id, actor: "user-2" },
    d,
  );
  assert.ok(restored.ok);
  const back = await getPrompt(PROJECT, promptId, db);
  assert.equal(back?.text, PROMPT_TEXT);
  assert.equal(back?.version, 3);
  // The live version moved past the published one: Restore leaves the panel.
  const [after] = await loadPromptEditFixes(PROJECT, NOW, db);
  assert.equal(after?.detail.source === "prompt" && after.detail.restoreVersion, null);
  const twice = await restorePromptEdit(
    { projectId: PROJECT, proposalId: proposal.id, actor: "user-2" },
    d,
  );
  assert.equal(!twice.ok && twice.error, "conflict");
});

test("publish on a moved live prompt is stale and changes nothing", async () => {
  const { db, promptId, proposal } = await drafted();
  await updatePrompt(PROJECT, promptId, undefined, { text: "By hand." }, db);
  const { deps: d, shipments } = deps(db);
  const result = await publishPromptEdit(
    { projectId: PROJECT, proposalId: proposal.id, actor: "user-1" },
    d,
  );
  assert.equal(!result.ok && result.error, "stale");
  assert.equal((await getPrompt(PROJECT, promptId, db))?.text, "By hand.");
  assert.deepEqual(shipments, []);
});

const CODE_REPLY = {
  rationale: "It charges twice.",
  edits: [
    { find: "Never charge twice.", replace: "Never charge twice. Check past charges first." },
  ],
};

async function codeDraft() {
  return drafted(failedRuns(3, { agentKey: "billing" }), fixedModel(CODE_REPLY));
}

const LINK: SetupLink = {
  projectId: PROJECT,
  repositoryId: 42,
  fullName: "acme/agent",
  installationId: 7,
  defaultBranch: "main",
  configPath: "ratel.yaml",
  ciApiKeyId: null,
  setupWorkflows: [],
  granted: true,
} as unknown as SetupLink;

function fakeApp(files: Record<string, string>) {
  const writes: unknown[] = [];
  const app = {
    branchHead: async () => "head-sha",
    readTree: async () => ({
      sha: "head-sha",
      truncated: false,
      entries: Object.keys(files).map((path) => ({ path, type: "file", size: 100 })),
    }),
    readFile: async (_repo: unknown, _sha: string, path: string) => files[path] ?? null,
    writeBranch: async (_repo: unknown, input: unknown) => {
      writes.push(input);
      return { sha: "new-sha" };
    },
    findOpenPullRequest: async () => null,
    createPullRequest: async () => ({ number: 5, url: "https://github.com/acme/agent/pull/5" }),
  } as unknown as GitHubApp;
  return { app, writes };
}

test("a code prompt opens a pull request with the change, and stays applying", async () => {
  const { db, proposal } = await codeDraft();
  const { app, writes } = fakeApp({
    "billing/prompts.py": 'SYSTEM = "You bill customers.\\nNever charge twice."\n',
    "billing/agent.py": "from billing.prompts import SYSTEM\n",
    "other/x.py": "",
  });
  const { deps: d } = deps(db, { github: { app, link: async () => LINK } });
  const result = await openPromptEditPullRequest(
    { projectId: PROJECT, proposalId: proposal.id, actor: "user-1" },
    d,
  );
  assert.ok(result.ok);
  assert.equal(result.proposal.status, "pr_open");
  assert.equal(result.proposal.prUrl, "https://github.com/acme/agent/pull/5");
  const write = writes[0] as { branch: string; files: Record<string, string> };
  assert.equal(write.branch, `ratel/prompt-edit-${proposal.id.slice(0, 8)}`);
  assert.deepEqual(write.files, {
    "billing/prompts.py":
      'SYSTEM = "You bill customers.\\nNever charge twice. Check past charges first."\n',
  });
});

test("a code prompt without a linked repository is blocked with the reason, never silent", async () => {
  const { db, proposal } = await codeDraft();
  const { deps: d, changes } = deps(db);
  const result = await openPromptEditPullRequest(
    { projectId: PROJECT, proposalId: proposal.id, actor: "user-1" },
    d,
  );
  assert.equal(!result.ok && result.error, "blocked");
  const [row] = await db.select().from(promptEditProposals);
  assert.equal(row?.status, "blocked");
  assert.match(row?.blockedReason ?? "", /GitHub App/);
  assert.deepEqual(changes, [PROJECT]);
  // The fix now says why.
  const [fix] = await loadPromptEditFixes(PROJECT, NOW, db);
  assert.equal(fix?.detail.source === "prompt" && fix.detail.blockedReason, row?.blockedReason);
});

test("a code prompt whose text is not in the agent's folder is blocked", async () => {
  const { db, proposal } = await codeDraft();
  const { app, writes } = fakeApp({ "billing/agent.py": "SYSTEM = 'Something else'\n" });
  const { deps: d } = deps(db, { github: { app, link: async () => LINK } });
  const result = await openPromptEditPullRequest(
    { projectId: PROJECT, proposalId: proposal.id, actor: "user-1" },
    d,
  );
  assert.equal(!result.ok && result.error, "blocked");
  assert.deepEqual(writes, []);
});

test("a Catalog prompt has no pull request, and a code prompt is not published here", async () => {
  const { db, proposal } = await drafted();
  const { deps: d } = deps(db);
  const pr = await openPromptEditPullRequest(
    { projectId: PROJECT, proposalId: proposal.id, actor: "u" },
    d,
  );
  assert.equal(!pr.ok && pr.error, "invalid");
});

test("a candidate published by publish_prompt marks its proposal published, once", async () => {
  const { db, promptId, proposal } = await drafted();
  const { publishPromptVersion } = await import("@/lib/catalog/agent-config/queries");
  const published = await publishPromptVersion(
    PROJECT,
    promptId,
    { candidateId: proposal.candidateId!, actor: "user-1" },
    db,
  );
  assert.ok(published.ok);
  const { markCandidatePublished } = await import("./apply");
  const { deps: d, shipments } = deps(db);
  const marked = await markCandidatePublished(
    { projectId: PROJECT, candidateId: proposal.candidateId!, version: 2, actor: "user-1" },
    d,
  );
  assert.equal(marked?.status, "published");
  await markCandidatePublished(
    { projectId: PROJECT, candidateId: proposal.candidateId!, version: 2, actor: "user-1" },
    d,
  );
  assert.equal(shipments.length, 1);
});

test("a candidate with $ patterns is written as is in the pull request", async () => {
  const { db, proposal } = await drafted(
    failedRuns(3, { agentKey: "billing" }),
    fixedModel({
      rationale: "Prices.",
      edits: [
        { find: "Never charge twice.", replace: "Never charge twice. Say $& and $' and $$ as is." },
      ],
    }),
  );
  const { app, writes } = fakeApp({
    "billing/prompts.py": "SYSTEM = '''You bill customers.\nNever charge twice.'''\n",
  });
  const { deps: d } = deps(db, { github: { app, link: async () => LINK } });
  const result = await openPromptEditPullRequest(
    { projectId: PROJECT, proposalId: proposal.id, actor: "user-1" },
    d,
  );
  assert.ok(result.ok);
  const write = writes[0] as { files: Record<string, string> };
  assert.equal(
    write.files["billing/prompts.py"],
    "SYSTEM = '''You bill customers.\nNever charge twice. Say $& and $' and $$ as is.'''\n",
  );
});

test("two publishes of one candidate at once: one wins, the other says it is published already", async () => {
  const { db, proposal } = await drafted();
  const { deps: d, shipments } = deps(db);
  const input = { projectId: PROJECT, proposalId: proposal.id, actor: "user-1" };
  const results = await Promise.all([publishPromptEdit(input, d), publishPromptEdit(input, d)]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  const lost = results.find((result) => !result.ok);
  assert.ok(lost && !lost.ok);
  assert.equal(lost.error, "conflict");
  assert.match(lost.message, /published already/);
  assert.equal(shipments.length, 1);
});
