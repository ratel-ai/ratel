/**
 * Seeds one card of the project agent for each kind of evidence, on the seeded project of a verify
 * run: a chart, a fix (a prompt edit with its sandbox test), one run, more runs, an eval, an alert
 * proposal, the alerts that real projects get (a rate that falls, with no reading, or with long words;
 * a query with no chart), a change of the code with the run behind it, a decision with its facts, a list of facts,
 * only a reason, and only text. All synthetic. Prints one JSON line
 * with the card ids by kind. Refuses a database that is not on this machine.
 *
 *   cd web && pnpm exec tsx ../.claude/skills/verify/seed-cards.mts <project-slug> [--clear] [kind ...]
 *
 * With no kind it posts them all, the first one of the list on top. `--clear` first closes the open cards.
 */
import { createHash, randomUUID } from "node:crypto";
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { createAgentCardsService } from "@/lib/agents/cards/core-service";
import { createPrompt } from "@/lib/catalog/agent-config/queries";
import { promptVersions } from "@/lib/catalog/agent-config/schema";
import { assertLocalDatabase } from "@/lib/console/seed/local-database";
import { stableProjectId } from "@/lib/console/seed/replace-project";
import type { AgentCardInput } from "@/lib/contracts/agent-cards";
import { metricQuery, QUERY_VERSION } from "@/lib/contracts/query";
import { getDb } from "@/lib/platform/db/client";
import { listTraces } from "@/lib/synthesis/traces/queries";
import {
  evalCases,
  evalCaseVersions,
  evalDatasets,
  evalDefinitions,
  evalDefinitionVersions,
  evalExperiments,
  evalTrials,
} from "@/lib/views/evals/schema";
import { fixTests } from "@/lib/views/fix-tests/schema";
import { testKeyOf } from "@/lib/views/fix-tests/start";
import { promptFixFacts } from "@/lib/views/prompt-edits/fixes";
import { promptEditProposals } from "@/lib/views/prompt-edits/schema";
import {
  sandboxes,
  sandboxRunConfigReads,
  sandboxRuns,
  sandboxVersions,
} from "@/lib/views/sandboxes/schema";

const CASES = 20;
/** The cases that pass before the change, and after it. */
const PASSED = { before: 14, after: 20 };
const BASE_TEXT = [
  "You answer questions about orders and refunds.",
  "Offer a refund on request.",
  "Be brief.",
].join("\n");
const CANDIDATE_TEXT = [
  "You answer questions about orders and refunds.",
  "Check the order date first.",
  "Refund only an order of the last 30 days.",
  "Be brief.",
].join("\n");
const SCORER = { id: "policy", name: "Follows the refund policy", hash: "policy-v1" };

const db = getDb();
type Card = Omit<AgentCardInput, "projectId">;

async function main(): Promise<void> {
  assertLocalDatabase("seed the agent's cards");
  const [slug = "site-copilot", ...rest] = process.argv.slice(2);
  const projectId = stableProjectId(LOCAL_ORGANIZATION_ID, slug);
  const cards = createAgentCardsService();
  if (rest.includes("--clear")) {
    for (const card of await cards.list(projectId, { limit: 100 })) {
      if (card.status === "open") await cards.expire(projectId, card.id);
    }
  }
  const kinds = rest.filter((arg) => !arg.startsWith("--"));
  const posts = await cardsOf(projectId);
  const wanted = kinds.length > 0 ? kinds : Object.keys(posts);
  const ids: Record<string, string> = {};
  // A list is newest first: the first kind is posted last.
  for (const kind of [...wanted].reverse()) {
    const card = posts[kind];
    if (!card) throw new Error(`no card "${kind}": one of ${Object.keys(posts).join(", ")}`);
    const posted = await cards.post({ ...card, projectId, dedupeKey: `verify-${kind}` });
    if (!posted.ok) {
      throw new Error(`${kind}: ${posted.message} ${posted.issues?.join("; ") ?? ""}`);
    }
    ids[kind] = posted.card.id;
  }
  process.stdout.write(`${JSON.stringify(ids)}\n`);
}

async function cardsOf(projectId: string): Promise<Record<string, Card>> {
  const traces = (await listTraces(projectId, { limit: 60 })).items;
  const failed = traces.filter((trace) => trace.errorCount > 0);
  const slow = [...traces].sort((a, b) => b.spanCount - a.spanCount);
  const { evalId, runId, fixId } = await seedFix(projectId);
  return {
    chart: {
      kind: "proposal",
      severity: "medium",
      title: "See where answers slow down",
      summary: "The slowest 5% of answers move a lot from day to day. I can keep their latency on a dashboard.",
      evidence: [],
      visual: [{ type: "widget", definition: LATENCY }],
      action: {
        operationId: "change_dashboard",
        params: { action: "create", name: "Answer latency" },
      },
    },
    fix: {
      kind: "proposal",
      severity: "high",
      title: "Refunds promised after the 30-day window",
      summary: "The agent offers a refund with no check of the order date. I tested a prompt change.",
      why: "Each refund outside the window is money that the policy does not give back.",
      evidence: [{ label: "Failed runs", value: "6" }],
      visual: [{ type: "fix", fixId }],
      action: { operationId: "decide_fix_request", params: { requestId: randomUUID(), outcome: "approved", publish: true } },
    },
    trace: {
      kind: "notification",
      severity: "low",
      title: "One tool took most of this answer",
      summary: "The person waited for one call. The model calls around it were fast.",
      evidence: [],
      visual: [{ type: "traces", traceIds: [slow[0]?.traceId ?? ""] }],
    },
    runs: {
      kind: "notification",
      severity: "critical",
      title: "A call failed in each of these runs",
      summary: "The agent tried again and gave an answer, but the person waited longer.",
      evidence: [],
      visual: [{ type: "traces", traceIds: failed.slice(0, 5).map((trace) => trace.traceId) }],
    },
    eval: {
      kind: "notification",
      severity: "info",
      title: "The refund eval passes more cases",
      summary: "The last run of the eval is better than the one before.",
      evidence: [],
      visual: [{ type: "eval", evalId, runId }],
    },
    alert: {
      kind: "proposal",
      severity: "medium",
      title: "Tell you when answers get slow",
      summary: "The p95 latency moved this week and nobody watches it.",
      evidence: [{ label: "Posts to", value: "the console" }],
      action: {
        operationId: "change_alert",
        params: {
          action: "create",
          alert: {
            name: "Slow answers",
            query: metricQuery("latency", "p95"),
            operator: "above",
            threshold: 9000,
            windowMinutes: 60,
            destinationIds: [],
          },
        },
      },
    },
    // A pass rate with no result yet, as most alerts of a new scorer: long words, and a chart too.
    rate: {
      kind: "proposal",
      severity: "low",
      title: "Watch the tone of kQ7mZx2LpV9rTb4W after its new greeting",
      summary:
        "The agent greets each person in a new way since Monday. The scorer reads the greeting and says if it is polite. No run has a result yet, so I cannot say how it goes. An alert tells you when fewer than 9 of 10 greetings pass.",
      evidence: [
        { label: "Greetings that the scorer read", value: "0" },
        { label: "The change went live", value: "Monday" },
      ],
      visual: [{ type: "widget", definition: LATENCY }],
      action: alertCall("The greeting of the night shift agent is polite", metricQuery("scorer_pass_rate", "rate"), "below", 0.9),
    },
    below: {
      kind: "proposal",
      severity: "low",
      title: "Know when answers get too short",
      summary: "A short answer often leaves a question open. I can watch the tokens of each answer.",
      evidence: [],
      action: alertCall("Short answers", metricQuery("tokens", "avg"), "below", 4_500),
    },
    failures: {
      kind: "proposal",
      severity: "medium",
      title: "Tell you when runs fail",
      summary: "No run failed this week, and nobody watches it. I can tell you when more than 5% of them fail.",
      evidence: [],
      action: alertCall("Failed runs", metricQuery("error_rate", "rate"), "above", 0.05),
    },
    query_alert: {
      kind: "proposal",
      severity: "low",
      title: "A tool is slow three times in a row",
      summary: "These three runs waited for the same tool. The alert counts such runs in one hour.",
      evidence: [],
      visual: [{ type: "traces", traceIds: slow.slice(0, 3).map((trace) => trace.traceId) }],
      action: alertCall("Slow tool", COUNT, "above", 3),
    },
    number_alert: {
      kind: "proposal",
      severity: "low",
      title: "Count the runs of each day",
      summary: "A day with few runs can mean that the agent is not reachable.",
      evidence: [],
      visual: [{ type: "widget", definition: { title: "Runs", query: COUNT, chart: "number" } }],
      action: alertCall("Few runs", COUNT, "below", 1),
    },
    many: {
      kind: "notification",
      severity: "low",
      title: "Ten runs of this week",
      summary: "I read them one by one. The long ones wait for a delivery date.",
      evidence: [],
      visual: [{ type: "traces", traceIds: traces.slice(0, 10).map((trace) => trace.traceId) }],
    },
    code: {
      kind: "proposal",
      severity: "medium",
      title: "Stop asking the same tool again",
      summary: "The tool timed out and the agent called it one more time. The change belongs in the code of the agent.",
      evidence: [],
      visual: [{ type: "traces", traceIds: [failed[0]?.traceId ?? ""] }],
      action: { operationId: "code_agent_update", params: { codeAgentId: randomUUID(), changes: { name: "Site Copilot" } } },
    },
    question: {
      kind: "proposal",
      severity: "medium",
      title: "Is a late delivery an issue?",
      summary: "People ask for the date of a delivery that is late. The agent answers them well.",
      evidence: [
        { label: "Asks in 7 days", value: "18" },
        { label: "Answered", value: "18" },
        { label: "Asked again", value: "2" },
        { label: "Gave a wrong date", value: "0" },
      ],
      action: { operationId: "set_issue_archived", params: { issueId: "late-delivery", archived: true } },
    },
    facts: {
      kind: "notification",
      severity: "info",
      title: "Two tools are offered and never called",
      summary: "The model reads their descriptions on each turn. Nobody asked for what they do.",
      evidence: [
        { label: "export_report", value: "0 calls" },
        { label: "schedule_demo", value: "0 calls" },
        { label: "Turns that offered them", value: "200" },
        { label: "Days without a call", value: "30" },
        { label: "Tools offered on each turn", value: "12" },
        { label: "Seen on", value: "Site Copilot" },
      ],
    },
    why: {
      kind: "notification",
      severity: "low",
      title: "Should an exchange count as a refund?",
      summary: "I found requests for a different size. No money was returned.",
      why: "The refund rate counts each of them today, so the figure reads higher than it is. Reply with the rule that you want, and I will use it from now on.",
      evidence: [],
    },
    text: {
      kind: "notification",
      severity: "info",
      title: "I read the runs of this week",
      summary: "Nothing new to decide. The agent answers as it did last week.",
      evidence: [],
    },
  };
}

/** An RQL text by hand: it gives one number, and no chart. */
const COUNT = { version: QUERY_VERSION, kind: "sql", rqlVersion: 1, text: "select count(*) as traces from traces" } as const;

function alertCall(name: string, query: object, operator: "above" | "below", threshold: number) {
  return {
    operationId: "change_alert",
    params: {
      action: "create",
      alert: { name, query, operator, threshold, windowMinutes: 60, destinationIds: [] },
    },
  };
}

const LATENCY = {
  title: "Answer latency (p95)",
  query: metricQuery("latency", "p95"),
  chart: "line",
};

/** A prompt edit drafted on failed runs, and its sandbox test: 14 cases pass before, 20 after. */
async function seedFix(projectId: string) {
  const [known] = await db.select().from(promptEditProposals);
  const [knownTest] = await db.select().from(fixTests);
  if (known && knownTest?.evalId && knownTest.candidateExperimentId) {
    return {
      fixId: `prompt:${known.id}`,
      evalId: knownTest.evalId,
      runId: knownTest.candidateExperimentId,
    };
  }
  const prompt = await createPrompt(
    { projectId, name: "refunds", text: BASE_TEXT, status: "published" },
    db,
  );
  if (!prompt.ok) throw new Error("the prompt was refused");
  const versions = await db.select().from(promptVersions);
  const base = versions.find((version) => version.promptId === prompt.row.id);
  if (!base) throw new Error("the prompt has no version");
  const [candidate] = await db
    .insert(promptVersions)
    .values({ ...base, id: randomUUID(), text: CANDIDATE_TEXT, version: null, baseVersion: 1, status: null, source: "proposal", publishedAt: null } as never)
    .returning();
  if (!candidate) throw new Error("no candidate");
  const [proposal] = await db
    .insert(promptEditProposals)
    .values({
      projectId,
      target: "catalog",
      targetKey: `catalog:${prompt.row.id}`,
      promptId: prompt.row.id,
      promptName: "refunds",
      baseVersion: "1",
      baseText: BASE_TEXT,
      candidateText: CANDIDATE_TEXT,
      candidateId: candidate.id,
      pattern: "The refund is outside the 30-day window",
      summary: "The agent checks the order date before it offers a refund.",
      evidence: { traceIds: [], errors: [], failedRuns: 6, windowDays: 7 },
      status: "ready",
      createdBy: "verify",
    })
    .returning();
  if (!proposal) throw new Error("no proposal");
  const { evalId, evalVersionId, runs } = await seedEval(projectId, [base.id, candidate.id]);
  const fixId = `prompt:${proposal.id}`;
  // The keys the app computes, so the test counts for the fix as it is now.
  const facts = (await promptFixFacts(projectId, new Date(), db)).get(fixId);
  if (!facts) throw new Error("the fix has no facts");
  await db.insert(fixTests).values({
    projectId,
    fixId,
    testKey: testKeyOf({ fixId, versionKey: facts.versionKey, evalId, evalVersionId }),
    versionKey: facts.versionKey,
    status: "completed",
    promptName: "refunds",
    evalId,
    evalName: "Refunds",
    baselineVersionId: base.id,
    baselineLabel: "v1",
    candidateVersionId: candidate.id,
    candidateLabel: "candidate on v1",
    baselineExperimentId: runs[0],
    candidateExperimentId: runs[1],
    startedBy: "auto",
    finishedAt: new Date(),
  });
  return { fixId, evalId, runId: runs[1] as string };
}

/** `promptIds`: the prompt version that the runs before and after the change read. */
async function seedEval(projectId: string, promptIds: readonly [string, string]) {
  const sandboxVersionId = await seedSandbox(projectId);
  const datasetId = randomUUID();
  const evalId = randomUUID();
  const versionId = randomUUID();
  const scorer = {
    id: SCORER.id,
    name: SCORER.name,
    gating: true,
    definition: { kind: "check", path: "output", op: "contains", value: "30" },
  };
  await db.insert(evalDatasets).values({
    id: datasetId,
    projectId,
    name: "Refund asks",
    kind: "fixed",
    createdBy: "verify",
  } as never);
  await db.insert(evalDefinitions).values({ id: evalId, projectId, name: "Refunds", createdBy: "verify" });
  await db.insert(evalDefinitionVersions).values({
    id: versionId,
    evalId,
    number: 1,
    datasetId,
    sandboxName: "support-bot",
    params: {},
    trials: 1,
    scorers: [scorer],
    createdBy: "verify",
  } as never);
  const cases = Array.from({ length: CASES }, (_, index) => ({
    caseId: randomUUID(),
    versionId: randomUUID(),
    number: 1,
    name: `Refund ask ${index + 1}`,
    evalId,
  }));
  await db.insert(evalCases).values(
    cases.map(({ caseId, name }) => ({ id: caseId, projectId, datasetId, name, createdBy: "verify" })),
  );
  await db.insert(evalCaseVersions).values(
    cases.map(({ caseId, versionId: id, name }) => ({
      id,
      caseId,
      number: 1,
      input: { value: { message: name } },
      earlierTurns: [],
      toolFixtures: {},
    })) as never,
  );
  const runs: string[] = [];
  for (const [side, passed] of [PASSED.before, PASSED.after].entries()) {
    const id = randomUUID();
    const sandboxRunIds = await seedSandboxRuns(projectId, sandboxVersionId, promptIds[side] ?? "");
    runs.push(id);
    await db.insert(evalExperiments).values({
      id,
      projectId,
      organizationId: LOCAL_ORGANIZATION_ID,
      evalId,
      datasetId,
      sandboxVersionId,
      sandboxName: "support-bot",
      gitCommit: createHash("sha1").update(id).digest("hex"),
      gitDirty: false,
      params: {},
      trialsPerCase: 1,
      caseVersions: cases,
      evalVersions: [{ evalId, versionId, number: 1, name: "Refunds", params: {}, trials: 1 }],
      scorerSnapshots: Object.fromEntries(
        cases.map((one) => [one.versionId, [{ ...scorer, hash: SCORER.hash }]]),
      ),
      startedBy: "verify",
      state: "completed",
      finishedAt: new Date(),
    } as never);
    await db.insert(evalTrials).values(
      cases.map((one, index) => {
        const result = index < passed ? "pass" : "fail";
        return {
          experimentId: id,
          caseVersionId: one.versionId,
          position: index,
          index: 0,
          sandboxRunId: sandboxRunIds[index],
          state: "done",
          result,
          scorers: [
            { scorerId: SCORER.id, name: SCORER.name, kind: "check", gating: true, status: result, reason: "" },
          ],
        };
      }) as never,
    );
  }
  return { evalId, evalVersionId: versionId, runs };
}

async function seedSandbox(projectId: string): Promise<string> {
  const sandboxId = randomUUID();
  const id = randomUUID();
  await db.insert(sandboxes).values({ id: sandboxId, projectId, name: "support-bot-cards" });
  await db.insert(sandboxVersions).values({
    id,
    projectId,
    sandboxId,
    config: {},
    bundleSha256: createHash("sha256").update(id).digest("hex"),
    bundleBytes: 1024,
    status: "ready",
  } as never);
  return id;
}

/** One finished run per case, each with its read of the pinned prompt version. */
async function seedSandboxRuns(projectId: string, versionId: string, promptVersionId: string) {
  const ids = Array.from({ length: CASES }, () => randomUUID());
  await db.insert(sandboxRuns).values(
    ids.map((id) => ({
      id,
      projectId,
      versionId,
      runInput: {},
      status: "completed",
      durationMs: 1_200,
      tokenHash: createHash("sha256").update(id).digest("hex"),
      timeoutS: 60,
      requestedBy: "verify",
      finishedAt: new Date(),
      usageRecordedAt: new Date(),
    })) as never,
  );
  await db.insert(sandboxRunConfigReads).values(
    ids.map((runId) => ({
      projectId,
      runId,
      ok: true,
      prompts: [{ name: "refunds", version: null, versionId: promptVersionId, pinned: true }],
    })) as never,
  );
  return ids;
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error(`[seed-cards] ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    process.exit(1);
  });
