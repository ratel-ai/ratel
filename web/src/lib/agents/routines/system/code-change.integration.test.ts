import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import type { ModelMessage, ToolSet } from "ai";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { githubEventSource } from "@/lib/agents/events/sources/github";
import { createDrizzleEventStore } from "@/lib/agents/events/store";
import { eventsTestDb, ORG, PROJECT } from "@/lib/agents/events/test-support";
import type { AgentModel, StepResult } from "@/lib/agents/runtime/model";
import { runAgentTurn } from "@/lib/agents/runtime/run";
import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { messageText } from "@/lib/agents/threads/types";
import { NOTIFY_TOOL_ID, withCardTools } from "@/lib/agents/tools/cards";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import type { McpAuthContext } from "@/lib/mcp/auth";
import type { getDb } from "@/lib/platform/db/client";
import { createDrizzleRoutineStore, type StartedRun } from "../store";
import { codeChangeOf } from "./code-change";
import {
  DEPLOYMENT_SETTLE_MINUTES,
  GITHUB_SYSTEM_ROUTINES,
  PUSH_SETTLE_MINUTES,
} from "./definitions";
import { systemTriage } from "./triage";

/**
 * The code change watch end to end on a migrated database: GitHub rows of a linked repository
 * become outbox events, a burst of pushes starts one run, a deployment waits for its settle time,
 * the triage reads the traces and alerts since the change, and the run makes one card that names
 * the change. A retry of the same change, and a change with nothing notable, make no card.
 */

const at = (time: string) => new Date(`2026-11-30T${time}:00Z`);
const sha = (digit: string) => digit.repeat(40);
const CHEAP = "cheap-model";
const STRONG = "strong-model";
const USAGE = { inputTokens: 100, outputTokens: 20, cachedTokens: 0 };
const auth: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
  organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
};
const allowAll = async (ids: string[]) => ids;

let client: PGlite;
let db: () => ReturnType<typeof getDb>;

before(async () => {
  ({ client, db } = await eventsTestDb());
  await client.exec(`
    insert into project_repositories (project_id, repository_id, full_name, default_branch, linked_by)
    values ('${PROJECT}', 4242, 'acme/support-agent', 'main', 'u');
  `);
  const routines = createDrizzleRoutineStore(db());
  // One per project of the organization.
  assert.equal(await routines.installSystem(GITHUB_SYSTEM_ROUTINES, allowAll, at("09:00")), 2);
});

after(async () => {
  await client.close();
});

/** Store GitHub deliveries and collect them into the outbox, as the drain steps do at `now`. */
async function deliver(
  rows: Array<{
    delivery: string;
    type: "push" | "deployment_status";
    sha: string;
    branch: string;
    at: string;
    environment?: string;
    conclusion?: string;
    message?: string;
  }>,
  now: Date,
) {
  for (const row of rows) {
    const summary = JSON.stringify({
      repository: "acme/support-agent",
      ...(row.message ? { headMessage: row.message, commits: 1 } : {}),
    });
    await client.query(
      `insert into github_events (project_id, repository_id, delivery_id, type, sha, branch, actor_login,
         environment, conclusion, occurred_at, summary, received_at)
       values ($1, 4242, $2, $3, $4, $5, 'octo', $6, $7, $8, $9, $8)`,
      [
        PROJECT,
        row.delivery,
        row.type,
        row.sha,
        row.branch,
        row.environment ?? null,
        row.conclusion ?? null,
        at(row.at).toISOString(),
        summary,
      ],
    );
  }
  const events = await githubEventSource(db, { allowed: allowAll }).collect({
    projects: [{ projectId: PROJECT, organizationId: ORG }],
    since: new Date(now.getTime() - 2 * 3_600_000),
    now,
  });
  await createDrizzleEventStore(db()).record(events);
  // Each event reached the outbox when it happened: the windows follow the outbox time.
  await client.exec("update agent_events set created_at = occurred_at");
}

/** `count` traces from `start`, one a minute, the first `errors` of them failing. */
async function traces(start: string, count: number, errors: number) {
  const rows: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const startedAt = new Date(at(start).getTime() + i * 60_000).toISOString();
    rows.push(
      `('${PROJECT}', 't-${start}-${i}', '${startedAt}', 800, ${i < errors}, 10, 5, 0.01, now())`,
    );
  }
  await client.exec(`
    insert into otel_trace_summaries
      (project_id, trace_id, started_at, duration_ms, has_error, input_tokens, output_tokens, cost_usd, spans_max_received_at)
    values ${rows.join(",")};
  `);
}

type Step = (input: { messages: ModelMessage[]; tools: ToolSet }) => Promise<StepResult>;

function model(steps: Step[]) {
  const calls: string[] = [];
  const agentModel: AgentModel = {
    async step(input) {
      calls.push(input.model);
      const next = steps.shift();
      if (!next) throw new Error("no more steps");
      return next(input);
    },
    async decide() {
      return { decision: "queue", usage: USAGE };
    },
  };
  return { agentModel, calls };
}

const say =
  (text: string): Step =>
  async () => ({
    text,
    toolCalls: [],
    responseMessages: [{ role: "assistant", content: text }],
    finished: true,
    usage: USAGE,
  });

/** The strong model tells the team, with a title of its own. */
const notify =
  (title: string): Step =>
  async ({ tools }) => {
    const input = {
      title,
      summary: "4 of 10 traces failed since the push; refund_order errors are new.",
      severity: "high",
      evidence: [{ label: "Error rate since", value: "40%" }],
    };
    const output = await tools[NOTIFY_TOOL_ID]?.execute?.(input, {
      toolCallId: "c1",
      messages: [],
      context: {},
    });
    return {
      text: "",
      toolCalls: [{ toolCallId: "c1", toolName: NOTIFY_TOOL_ID, input, output }],
      responseMessages: [{ role: "assistant", content: "notified" }],
      finished: false,
      usage: USAGE,
    };
  };

/** Run the routine's run as the job does: its triage on the run's events, its change on the card tools. */
async function runOf(started: StartedRun, agentModel: AgentModel, now: Date) {
  const routines = createDrizzleRoutineStore(db());
  const run = await routines.getRunByJob(started.jobId);
  assert.ok(run);
  const change = codeChangeOf(run.events);
  const store = createDrizzleThreadStore(db());
  const summary = await runAgentTurn(
    { id: started.jobId, projectId: PROJECT, payload: { threadId: started.threadId } },
    {
      store,
      model: agentModel,
      models: { cheap: CHEAP, strong: STRONG },
      budgetUsd: 10,
      maxSteps: 6,
      price: () => 0.001,
      track: (_model, call) => call(),
      traceId: () => undefined,
      toolset: async (thread) =>
        withCardTools(
          await buildAgentToolset(
            { auth },
            {
              operations: () => [],
              evalsEnabled: async () => false,
              repositoriesEnabled: async () => true,
            },
          ),
          {
            thread,
            store: createDrizzleCardStore(db()),
            limits: { dailyCap: 20, minSeverity: "low" },
            now: () => now,
            ...(change
              ? { change: { headline: change.headline, dedupeKey: change.dedupeKey } }
              : {}),
          },
        ),
      triage: () => systemTriage(run.routine, db(), now, run.events),
    },
  );
  const messages = await store.listMessages(started.threadId);
  return { summary, change, last: messageText(messages.at(-1) ?? { parts: [] }) };
}

async function cards() {
  const result = await client.query<{ title: string; dedupe_key: string; kind: string }>(
    `select title, dedupe_key, kind from agent_cards where project_id = '${PROJECT}' order by created_at`,
  );
  return result.rows;
}

test("three pushes in one burst start one run, and its one card names the commit and the branch", async () => {
  await traces("09:05", 40, 0);
  await deliver(
    [
      {
        delivery: "p1",
        type: "push",
        sha: sha("1"),
        branch: "main",
        at: "10:01",
        message: "Add refunds",
      },
      {
        delivery: "p2",
        type: "push",
        sha: sha("2"),
        branch: "main",
        at: "10:03",
        message: "Fix refunds",
      },
      { delivery: "f1", type: "push", sha: sha("9"), branch: "feat/x", at: "10:04" },
      {
        delivery: "p3",
        type: "push",
        sha: sha("3"),
        branch: "main",
        at: "10:05",
        message: "Retry refunds",
      },
    ],
    at("10:06"),
  );
  await traces("10:06", 10, 4);
  const routines = createDrizzleRoutineStore(db());
  assert.deepEqual(
    await routines.matchTriggered(at("10:10"), allowAll),
    [],
    "the burst window is open",
  );
  // The window closed at 10:15, but the newest push of the burst settles at 10:20.
  assert.equal(PUSH_SETTLE_MINUTES, 15);
  assert.deepEqual(
    await routines.matchTriggered(at("10:16"), allowAll),
    [],
    "the newest push has no data yet",
  );
  const started = await routines.matchTriggered(at("10:21"), allowAll);
  assert.equal(started.length, 1, "one run for the burst");
  const run = await routines.getRunByJob(started[0].jobId);
  assert.deepEqual(
    run?.events.map((event) => event.payload.sha),
    [sha("1"), sha("2"), sha("3")],
    "the feature branch push is not in it",
  );

  const { agentModel, calls } = model([
    say("INVESTIGATE: the error rate rose right after the push."),
    notify("Refund errors since the push"),
    notify("Refund errors since the push, again"),
    say("I told the team."),
  ]);
  const { change } = await runOf(started[0], agentModel, at("10:21"));
  assert.deepEqual(calls, [CHEAP, STRONG, STRONG, STRONG]);
  assert.equal(change?.headline, "Push 3333333 to main");
  const made = await cards();
  assert.equal(made.length, 1, "one card per change");
  assert.equal(made[0].title, "Push 3333333 to main: Refund errors since the push, again");
  assert.equal(made[0].dedupe_key, `github:change:${sha("3")}`);
  assert.equal(made[0].kind, "notification");

  // A retry of the same change: the triage finds the card and ends with no model call.
  const triage = await systemTriage(run?.routine ?? ({} as never), db(), at("10:25"), run?.events);
  assert.match(triage?.quiet ?? "", /already has a card/);
});

test("a failed deployment waits for its settle time, then updates the commit's one card", async () => {
  await deliver(
    [
      {
        delivery: "d1",
        type: "deployment_status",
        sha: sha("3"),
        branch: "main",
        at: "10:20",
        environment: "production",
        conclusion: "failure",
      },
    ],
    at("10:21"),
  );
  await traces("10:22", 10, 6);
  const routines = createDrizzleRoutineStore(db());
  // The window 10:20 to 10:25 is closed at 10:30, but the settle time runs to 10:35.
  assert.equal(DEPLOYMENT_SETTLE_MINUTES, 15);
  assert.deepEqual(await routines.matchTriggered(at("10:30"), allowAll), []);
  const started = await routines.matchTriggered(at("10:36"), allowAll);
  assert.equal(started.length, 1);
  const run = await routines.getRunByJob(started[0].jobId);
  const triage = await systemTriage(run?.routine ?? ({} as never), db(), at("10:36"), run?.events);
  assert.equal(triage?.quiet, undefined);
  assert.match(triage?.context ?? "", /Deployment of 3333333 to production failed/);
  assert.match(triage?.context ?? "", /updates the commit's card/);
  assert.match(triage?.context ?? "", /Error rate 60\.0% since the change \(\d+\.\d% before\)/);

  const { agentModel } = model([
    say("INVESTIGATE: errors after the deployment."),
    notify("Errors after the deployment"),
    say("Done."),
  ]);
  await runOf(started[0], agentModel, at("10:36"));
  const made = await cards();
  // One card per commit: the push's card is updated, no second card is made.
  assert.equal(made.length, 1);
  assert.equal(
    made[0].title,
    "Deployment of 3333333 to production failed: Errors after the deployment",
  );
  assert.equal(made[0].dedupe_key, `github:change:${sha("3")}`);
});

test("a push with nothing notable since makes no card and no model call", async () => {
  await client.exec("delete from otel_trace_summaries");
  await deliver(
    [{ delivery: "p4", type: "push", sha: sha("4"), branch: "main", at: "11:01", message: "Docs" }],
    at("11:02"),
  );
  await traces("11:02", 10, 0);
  const routines = createDrizzleRoutineStore(db());
  const started = await routines.matchTriggered(at("11:17"), allowAll);
  assert.equal(started.length, 1);
  const { agentModel, calls } = model([]);
  const { summary, last } = await runOf(started[0], agentModel, at("11:17"));
  assert.equal(summary.modelCalls, 0);
  assert.deepEqual(calls, []);
  assert.match(last, /^Nothing notable since Push 4444444 to main/);
  assert.equal((await cards()).length, 1, "no new card");
});

test("the code change watch is listed with the routines, and turned off it starts no run", async () => {
  const routines = createDrizzleRoutineStore(db());
  const listed = (await routines.list(PROJECT, "user_1")).filter((r) => r.origin === "system");
  const watch = listed.find((r) => r.systemKey === "code_change_watch");
  assert.equal(watch?.name, "Code change watch");
  assert.equal(watch?.enabled, true);
  await routines.update(watch?.id ?? "", { enabled: false }, at("11:20"));
  await deliver(
    [{ delivery: "p5", type: "push", sha: sha("5"), branch: "main", at: "11:31", message: "Bump" }],
    at("11:32"),
  );
  assert.deepEqual(await routines.matchTriggered(at("11:50"), allowAll), []);
});
