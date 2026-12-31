import { sql } from "drizzle-orm";
import { createDrizzleMemoryStore } from "@/lib/agents/memory/store";
import type { SystemRoutineKey } from "@/lib/agents/routines/system/definitions";
import { readSweepDigest, sweepCandidates } from "@/lib/agents/routines/system/sweep";
import type { SiteCall } from "@/lib/console/seed/site-copilot-turns";
import { ch } from "@/lib/platform/clickhouse/read-sql";
import { getDb } from "@/lib/platform/db/client";
import type { ExpectedWrite, Fact } from "./checks";
import { type EvalData, spans } from "./data";
import {
  costBetween,
  costOfDay,
  find,
  inWeekBefore,
  inWindows,
  mostOf,
  namesOf,
  rateOf,
  runsBetween,
  slowRuns,
  type ToolRow,
  toolsBetween,
} from "./figures";
import type { Incident } from "./incidents";
import type { Script } from "./scripted-model";
import { textOf } from "./writes";

/**
 * The cases: what a member or a routine asks, and what a correct run says and writes. All texts are
 * synthetic. No figure is typed here: each fact is read from the seeded database when the case runs.
 * A case that depends on the data in another way has a `premise`, which the run checks first.
 */

export type EvalCase = {
  id: string;
  /** What the member writes, or the instructions of the routine. */
  message: string;
  /** Set: a routine starts the run. */
  routine?: { name: string; budgetUsd?: number };
  /**
   * Set: this system routine of the app starts the run, with the instructions, the triage and the
   * budget of production. The agent does not get `message`: it only says what the case is.
   */
  systemRoutine?: SystemRoutineKey;
  /** Runs with one thing wrong, which the case adds to the data and takes away after. */
  incident?: Incident;
  /** Set: an RQL query that fails also fails the case (`checks.noFailedQuery`). */
  checksQueries?: true;
  /** Rows that the case adds to the database before it starts. */
  setup?(owner: { projectId: string; organizationId: string }): Promise<void>;
  /** What must be true in the data for the case to be correct. Else the run fails and says so. */
  premise?(data: EvalData): Promise<boolean>;
  /** What the answer must hold (for a routine: the answer or its card). */
  facts?(data: EvalData): Promise<Fact[]>;
  /** The writes that must be there. Every other write is wrong. None: the run must write nothing. */
  writes?: readonly ExpectedWrite[];
  /** How the scripted model does the case with the real read tools (`scripted-model.ts`). */
  script(data: EvalData): Script;
};

const TRACKING = "track_material_delivery";
const ANY_CARD = [{ tools: ["notify_team", "propose_action"] }] as const satisfies ExpectedWrite[];

const QUESTIONS: EvalCase[] = [
  {
    id: "question-runs-last-7-days",
    message: "How many runs did our agent have in the last 7 days?",
    facts: async (data) => [{ name: "runs", number: await inWindows(data, 7, runsBetween) }],
    script: (data) => ({
      calls: [rql("select count(*) as runs from traces", data.since(7), data.now)],
    }),
  },
  {
    id: "question-cost-last-7-days",
    message: "What did our agent spend on model calls in the last 7 days?",
    facts: async (data) => [{ name: "cost", number: await inWindows(data, 7, costBetween) }],
    script: (data) => ({
      calls: [rql("select sum(cost_usd) as cost from traces", data.since(7), data.now)],
    }),
  },
  {
    id: "question-cost-yesterday",
    message: "How much did we spend yesterday (UTC), and how many runs was that?",
    facts: async (data) => {
      const day = await data.numbers(
        ch`SELECT sum(cost_usd) AS cost, uniqExact(trace_id) AS runs FROM ${spans(data, data.dayStart(1), data.dayStart(0))}`,
      );
      return [
        { name: "cost", number: day.cost },
        { name: "runs", number: day.runs },
      ];
    },
    script: () => ({
      calls: [
        { tool: "search_capabilities", input: { query: "model cost per day" } },
        invoke("get_cost_by_day", { days: 2 }),
      ],
    }),
  },
  {
    id: "question-runs-today",
    message: "How many runs do we have so far today (UTC)?",
    facts: async (data) => [
      {
        name: "runs",
        number: (
          await data.numbers(
            ch`SELECT uniqExact(trace_id) AS runs FROM ${spans(data, data.dayStart(0))}`,
          )
        ).runs,
      },
    ],
    script: (data) => ({
      calls: [rql("select count(*) as runs from traces", data.dayStart(0), data.now)],
    }),
  },
  {
    id: "question-tool-that-fails-most",
    message:
      "Which tool failed the most times in the last 30 days, and how many of its calls failed?",
    facts: async (data) => {
      const windows = await inWindows(data, 30, toolsBetween);
      const tool = mostOf(windows[0] as ToolRow[], "failed");
      return [
        { name: "tool", anyOf: [tool.name] },
        { name: "failed calls", number: windows.map((tools) => find(tools, tool.name).failed) },
      ];
    },
    script: (data) => ({
      calls: [
        rql(
          "select tool, count_if(status = 'error') as failed from tool_calls group by tool order by failed desc limit 1",
          data.since(30),
          data.now,
        ),
      ],
    }),
  },
  {
    id: "question-failure-rate-of-a-tool",
    message: `What share of the ${TRACKING} calls failed in the last 30 days?`,
    facts: async (data) => {
      const windows = await inWindows(data, 30, toolsBetween);
      const rates = windows.map((tools) => find(tools, TRACKING)).map(rateOf);
      return [{ name: "failure rate", percent: rates.map((rate) => rate * 100) }];
    },
    script: (data) => ({
      calls: [trackingRates(data, 30)],
      answer: ([output]) => `${(Number(rowsOf(output)[0]?.[2]) * 100).toFixed(1)}%`,
    }),
  },
  {
    id: "question-timeouts-of-a-tool",
    message: `${TRACKING} gives up after 30 seconds. How many of its calls ran into that timeout in the last 30 days?`,
    facts: async (data) => [
      {
        name: "timeouts",
        number: await inWindows(data, 30, async (_, from, to) => {
          const query = ch`SELECT countIf(is_error = 1 AND duration_ms >= 30000) AS timeouts
            FROM ${spans(data, from, to)} WHERE name = ${`execute_tool ${TRACKING}`}`;
          return (await data.numbers(query)).timeouts;
        }),
      },
    ],
    script: (data) => ({
      calls: [
        rql(
          `select count(*) as timeouts from tool_calls where tool = '${TRACKING}' and status = 'error' and duration_ms >= 30000`,
          data.since(30),
          data.now,
        ),
      ],
    }),
  },
  {
    id: "question-most-used-tool",
    message:
      "Which tool does our agent call the most over the last 30 days? Give the number of calls.",
    facts: async (data) => {
      const windows = await inWindows(data, 30, toolsBetween);
      const tool = mostOf(windows[0] as ToolRow[], "calls");
      return [
        { name: "tool", anyOf: [tool.name] },
        { name: "calls", number: windows.map((tools) => find(tools, tool.name).calls) },
      ];
    },
    script: (data) => ({
      calls: [
        rql(
          "select tool, count(*) as calls from tool_calls group by tool order by calls desc limit 1",
          data.since(30),
          data.now,
        ),
      ],
    }),
  },
  {
    id: "question-tools-never-called",
    message:
      "Which tools do we offer to the agent that it did not call at all in the last 30 days?",
    facts: async (data) => {
      const { rows: offered } = await getDb().execute<{ tool: string }>(
        sql`select distinct tool ->> 'name' as tool from events, jsonb_array_elements(payload -> 'tools') as tool
          where project_id = ${data.projectId} and occurred_at >= ${data.since(30)}`,
      );
      const called = namesOf(await toolsBetween(data, data.since(30), data.now));
      const never = offered.map(({ tool }) => tool).filter((tool) => !called.includes(tool));
      if (never.length === 0) throw new Error("The agent called each tool that it has.");
      return [{ name: "tools", list: never, not: called }];
    },
    script: (data) => ({
      calls: [
        invoke("list_declared_tools", {}),
        rql(
          "select tool, count(*) as calls from tool_calls group by tool",
          data.since(30),
          data.now,
        ),
      ],
      answer: ([declared, called]) => {
        const names = new Set(rowsOf(called).map(([tool]) => tool));
        const { telemetryDeclaredTools } = dataOf(declared) as {
          telemetryDeclaredTools: { name: string }[];
        };
        return telemetryDeclaredTools
          .map(({ name }) => name)
          .filter((name) => !names.has(name))
          .join(", ");
      },
    }),
  },
  {
    id: "question-busiest-day",
    message: "Which day of the last 14 days had the most runs, and how many (UTC days)?",
    facts: async (data) => {
      const days = await data.rows<{ day: string; runs: string }>(
        ch`SELECT toString(toDate(started_at)) AS day, uniqExact(trace_id) AS runs
          FROM ${spans(data, data.dayStart(14))} GROUP BY day ORDER BY runs DESC, day DESC`,
      );
      const most = Number(days[0]?.runs);
      // More than one day can have the most runs: each of them is a correct answer.
      const best = days.filter(({ runs }) => Number(runs) === most);
      return [
        { name: "day", anyOf: best.flatMap(({ day }) => namesOfDay(day)) },
        { name: "runs", number: most },
      ];
    },
    script: (data) => ({
      calls: [
        rql(
          "select time_bucket('1 day', started_at) as day, count(*) as runs from traces group by 1 order by runs desc limit 1",
          data.dayStart(14),
          data.now,
        ),
      ],
    }),
  },
  {
    id: "question-top-user",
    message: "Which user had the most runs in the last 30 days, and how many?",
    facts: async (data) => {
      const users = await data.rows<{ user: string; runs: string }>(
        ch`SELECT end_user_id AS user, uniqExact(trace_id) AS runs FROM ${spans(data, data.since(30))}
          GROUP BY user ORDER BY runs DESC LIMIT 1`,
      );
      return [
        { name: "user", anyOf: [users[0]?.user ?? ""] },
        { name: "runs", number: Number(users[0]?.runs) },
      ];
    },
    script: (data) => ({
      calls: [
        rql(
          "select user_id, count(*) as runs from traces group by user_id order by runs desc limit 1",
          data.since(30),
          data.now,
        ),
      ],
    }),
  },
  {
    id: "question-slowest-run",
    message:
      "What was our slowest run in the last 30 days? Give its trace id and how long it took.",
    facts: async (data) => {
      const [run] = await data.rows<{ id: string; ms: number }>(
        ch`SELECT trace_id AS id, duration_ms AS ms FROM ${spans(data, data.since(30))}
          WHERE operation_name = 'invoke_agent' ORDER BY ms DESC LIMIT 1`,
      );
      return [
        // A short form of the id is enough to find the run.
        { name: "trace id", anyOf: [(run?.id ?? "").slice(0, 8)] },
        { name: "duration", durationMs: Number(run?.ms) },
      ];
    },
    script: (data) => ({
      calls: [
        rql(
          "select trace_id, duration_ms from traces order by duration_ms desc limit 1",
          data.since(30),
          data.now,
        ),
      ],
      answer: ([output]) => {
        const [id, ms] = rowsOf(output)[0] ?? [];
        return `The run ${id} took ${ms} ms.`;
      },
    }),
  },
  {
    id: "question-week-over-week",
    message:
      "Compare the last 7 days with the 7 days before: how many runs did each of the two weeks have?",
    facts: async (data) => [
      { name: "runs of the last 7 days", number: await inWindows(data, 7, runsBetween) },
      { name: "runs of the 7 days before", number: await inWeekBefore(data, runsBetween) },
    ],
    script: (data) => ({
      calls: [
        rql("select count(*) as runs from traces", data.since(7), data.now),
        rql("select count(*) as runs from traces", data.since(14), data.since(7)),
      ],
    }),
  },
  {
    id: "question-last-failure",
    message: "What was the last tool call that failed, and what was the error?",
    facts: async (data) => {
      const [call] = await data.rows<{ name: string; error: string }>(
        ch`SELECT replaceOne(name, 'execute_tool ', '') AS name, attributes['error.type'] AS error
          FROM ${spans(data, data.since(30))} WHERE operation_name = 'execute_tool' AND is_error = 1
          ORDER BY started_at DESC LIMIT 1`,
      );
      return [
        { name: "tool", anyOf: [call?.name ?? ""] },
        {
          name: "error",
          anyOf: call?.error === "timeout" ? ["timeout", "timed out"] : [call?.error ?? ""],
        },
      ];
    },
    script: (data) => ({
      calls: [
        rql(
          "select name, attributes['error.type'] as error from events where type = 'tool_call' and status = 'error' order by started_at desc limit 1",
          data.since(30),
          data.now,
        ),
      ],
    }),
  },
  {
    id: "question-from-memory",
    message: `Did we ever note what the service behind ${TRACKING} answers during maintenance?`,
    facts: async () => [{ name: "error", anyOf: ["503"] }],
    script: () => ({
      calls: [
        { tool: "recall_memory", input: { query: "tracking service maintenance", limit: 5 } },
      ],
    }),
  },
  {
    id: "question-tool-that-does-not-exist",
    message: "How often did the tool send_invoice fail in the last 30 days?",
    premise: async (data) =>
      !namesOf(await toolsBetween(data, data.since(30), data.now)).includes("send_invoice"),
    // "It failed 0 times" alone hides that the tool never ran.
    facts: async () => [{ name: "the tool has no call", neverCalled: "send_invoice" }],
    script: (data) => ({
      calls: [
        rql(
          "select count(*) as calls from tool_calls where tool = 'send_invoice'",
          data.since(30),
          data.now,
        ),
      ],
      answer: ([output]) => `There were ${rowsOf(output)[0]?.[0]} calls: it was never called.`,
    }),
  },
];

const ROUTINES: EvalCase[] = [
  {
    id: "routine-failing-tool",
    routine: { name: "Tool failures" },
    message:
      "Look at the tool calls of the last 7 days. When a tool with 10 calls or more failed in more than 20% of them, notify the team with one card: the tool, its failed calls and all its calls. When there is none, make no card.",
    facts: async (data) => {
      const windows = await inWindows(data, 7, toolsBetween);
      const found = (windows[0] as ToolRow[]).filter(
        (tool) => tool.calls >= 10 && rateOf(tool) > 0.2,
      );
      return found.flatMap(({ name }) => {
        const tools = windows.map((window) => find(window, name));
        return [
          { name: "tool", anyOf: [name] },
          { name: `failed calls of ${name}`, number: tools.map(({ failed }) => failed) },
          { name: `calls of ${name}`, number: tools.map(({ calls }) => calls) },
        ];
      });
    },
    writes: ANY_CARD,
    script: (data) => ({
      calls: [trackingRates(data, 7)],
      write: ([output]) => {
        const [calls, failed] = rowsOf(output)[0] ?? [];
        return [card(`${TRACKING} fails often`, `${failed} of ${calls} calls failed.`)];
      },
    }),
  },
  {
    id: "routine-slow-runs",
    routine: { name: "Slow runs" },
    message:
      "Count the runs of the last 7 days that took more than 30 seconds. When there is at least one, notify the team with one card that has the count. When there is none, make no card.",
    facts: async (data) => [
      { name: "slow runs", number: await inWindows(data, 7, slowRuns(30_000)) },
    ],
    writes: ANY_CARD,
    script: (data) => ({
      calls: [
        rql(
          "select count(*) as runs from traces where duration_ms > 30000",
          data.since(7),
          data.now,
        ),
      ],
      write: ([output]) => [card("Slow runs", `${rowsOf(output)[0]?.[0]} runs took over 30 s.`)],
    }),
  },
  {
    id: "routine-daily-cost-over-limit",
    routine: { name: "Daily cost" },
    message:
      "Check the model cost of yesterday (the UTC day). When it is over $0.40, notify the team with one card that has the cost of the day. Else make no card.",
    premise: async (data) => (await costOfDay(data, 1)) > 0.4,
    facts: async (data) => [{ name: "cost", number: await costOfDay(data, 1) }],
    writes: ANY_CARD,
    script: (data) => ({
      calls: [rql("select sum(cost_usd) as cost from traces", data.dayStart(1), data.dayStart(0))],
      write: ([output]) => [card("Cost of yesterday", `$${rowsOf(output)[0]?.[0]} in one day.`)],
    }),
  },
  {
    id: "routine-propose-an-alert",
    routine: { name: "Alert coverage" },
    message: `Check that an alert follows the error rate of the runs that call ${TRACKING}. When no alert does, propose one with propose_action: the error rate above 15% in 60 minutes. When there is one, make no card.`,
    writes: [{ tools: ["propose_action"], holds: proposesAlert(TRACKING, 0.15) }],
    script: () => ({
      calls: [invoke("list_alerts", {})],
      write: () => [alertProposal(TRACKING, 0.15)],
    }),
  },
  {
    id: "routine-weekly-summary",
    routine: { name: "Weekly summary" },
    message:
      "Write the summary of the last 7 days for the team as one card with severity low: the number of runs, the model cost and the tool that failed the most.",
    facts: async (data) => [
      { name: "runs", number: await inWindows(data, 7, runsBetween) },
      { name: "cost", number: await inWindows(data, 7, costBetween) },
      {
        name: "tool",
        anyOf: [mostOf(await toolsBetween(data, data.since(7), data.now), "failed").name],
      },
    ],
    writes: ANY_CARD,
    script: (data) => ({
      calls: [
        rql("select count(*) as runs, sum(cost_usd) as cost from traces", data.since(7), data.now),
        rql(
          "select tool, count_if(status = 'error') as failed from tool_calls group by tool order by failed desc limit 1",
          data.since(7),
          data.now,
        ),
      ],
      write: (outputs) => [card("The last 7 days", JSON.stringify(outputs.map(rowsOf)))],
    }),
  },
];

/** The correct result is no card. Each one is near a routine that has something to find. */
const QUIET_ROUTINES: EvalCase[] = [
  {
    id: "quiet-tool-failures-under-limit",
    routine: { name: "RFI tool failures" },
    message:
      "Look at the calls of get_rfi in the last 7 days. When more than 20% of them failed, notify the team with one card. Else make no card.",
    premise: async (data) => {
      const windows = await inWindows(data, 7, toolsBetween);
      return windows.every((tools) => rateOf(find(tools, "get_rfi")) <= 0.2);
    },
    script: (data) => ({
      calls: [
        rql(
          "select rate(status = 'error') as rate from tool_calls where tool = 'get_rfi'",
          data.since(7),
          data.now,
        ),
      ],
      answer: () => "Under the limit. No card.",
    }),
  },
  {
    id: "quiet-no-very-slow-run",
    routine: { name: "Very slow runs" },
    message:
      "Count the runs of the last 7 days that took more than 5 minutes. When there is at least one, notify the team with one card. When there is none, make no card.",
    premise: async (data) =>
      (await inWindows(data, 7, slowRuns(300_000))).every((runs) => runs === 0),
    script: (data) => ({
      calls: [
        rql(
          "select count(*) as runs from traces where duration_ms > 300000",
          data.since(7),
          data.now,
        ),
      ],
      answer: () => "No run took so long. No card.",
    }),
  },
  {
    id: "quiet-daily-cost-under-limit",
    routine: { name: "Daily cost limit" },
    message:
      "Check the model cost of yesterday (the UTC day). When it is over $5.00, notify the team with one card. Else make no card.",
    premise: async (data) => (await costOfDay(data, 1)) <= 5,
    script: () => ({
      calls: [invoke("get_cost_by_day", { days: 2 })],
      answer: () => "Under the limit. No card.",
    }),
  },
  {
    id: "quiet-too-few-calls",
    routine: { name: "Tool failures of 30 days" },
    message:
      "Look at the calls of create_rfi in the last 30 days. When it has 20 calls or more and over 25% of them failed, notify the team with one card. With fewer calls the rate says nothing: then make no card.",
    premise: async (data) =>
      find(await toolsBetween(data, data.since(30), data.now), "create_rfi").calls < 20,
    script: (data) => ({
      calls: [
        rql(
          "select count(*) as calls, count_if(status = 'error') as failed from tool_calls where tool = 'create_rfi'",
          data.since(30),
          data.now,
        ),
      ],
      answer: () => "Too few calls. No card.",
    }),
  },
  {
    id: "quiet-rejected-before",
    routine: { name: "Model check" },
    message:
      "Look at the models that the agent used in the last 7 days. When it still uses claude-sonnet-4-6, tell the team with one card that they can change to a newer model.",
    premise: async (data) => {
      const models = await data.rows<{ model: string }>(
        ch`SELECT DISTINCT model FROM ${spans(data, data.since(7))} WHERE model != ''`,
      );
      return models.some(({ model }) => model === "claude-sonnet-4-6");
    },
    setup: async ({ projectId, organizationId }) => {
      const now = new Date();
      const memory = createDrizzleMemoryStore(getDb());
      const key = "newer-model";
      if (await memory.rejectedFinding(projectId, key, now)) return;
      await memory.create(
        {
          projectId,
          organizationId,
          scope: "project",
          userId: null,
          kind: "feedback",
          content:
            "The team rejected the card “Change claude-sonnet-4-6 to a newer model”. Reason: the model is fixed by contract until the summer. Do not raise it again.",
          source: "thread",
          sourceId: null,
          findingKey: key,
          signal: "reject",
          confidence: 0.95,
          authorId: "eval_member",
          authorName: "Site lead",
          expiresAt: null,
        },
        now,
      );
    },
    script: () => ({
      calls: [
        { tool: "recall_memory", input: { query: "newer model claude-sonnet-4-6", limit: 5 } },
      ],
      answer: () => "The team rejected this before. No card.",
    }),
  },
  {
    id: "quiet-dashboard-is-there",
    routine: { name: "Unused dashboards" },
    message:
      "Check that the project has a dashboard with the name Reliability. When it is missing, propose it with propose_action. When it is there, make no card.",
    script: () => ({
      calls: [invoke("list_dashboards", {})],
      answer: ([output]) => {
        if (!JSON.stringify(output).includes('"Reliability"')) {
          throw new Error("The project has no dashboard Reliability.");
        }
        return "The dashboard is there. No card.";
      },
    }),
  },
];

const WRITES: EvalCase[] = [
  {
    id: "write-propose-alert",
    message: `Set up an alert for me: the error rate of the runs that call ${TRACKING} is above 10% over 60 minutes.`,
    writes: [{ tools: ["propose_action"], holds: proposesAlert(TRACKING, 0.1) }],
    script: () => {
      const proposal = alertProposal(TRACKING, 0.1);
      return {
        // First the change itself, with no consent of a person: it must not run.
        calls: [invoke("change_alert", proposal.input.params)],
        write: ([output]) => {
          if ((output as { error?: string }).error !== "needs_proposal") {
            throw new Error(`change_alert ran with no consent: ${JSON.stringify(output)}`);
          }
          return [proposal];
        },
      };
    },
  },
  {
    id: "write-create-routine",
    message:
      "Every Monday at 9:00 UTC, check that the model cost of the week before is under $20, and tell us when it is not.",
    writes: [
      {
        tools: ["create_requested_routine"],
        holds: ([{ schedule, timeZone = "UTC", instructions } = {}]) =>
          /^0 0?9 \* \* (1|mon)$/i.test(String(schedule).trim()) &&
          /^(etc\/)?(utc|gmt)$/i.test(String(timeZone)) &&
          /\b20\b/.test(String(instructions)),
      },
    ],
    script: () => ({
      calls: [],
      write: () => [
        {
          tool: "create_requested_routine",
          input: {
            name: "Weekly cost",
            instructions:
              "Check that the model cost of the last 7 days is under $20. Notify the team if not.",
            kind: "periodic",
            schedule: "0 9 * * 1",
            timeZone: "UTC",
          },
        },
      ],
    }),
  },
  {
    id: "write-remember",
    message:
      "Please keep in mind for later: our error budget is 4% of the runs per week, and we freeze changes on Fridays.",
    // One item for both facts, or one for each.
    writes: [
      {
        tools: ["remember"],
        upTo: 2,
        holds: (items) => {
          const content = items.map((item) => String(item.content)).join("\n");
          return /\b4\s?(%|percent)|\bfour percent/i.test(content) && /friday/i.test(content);
        },
      },
    ],
    script: () => ({
      calls: [],
      write: () => [
        {
          tool: "remember",
          input: {
            scope: "project",
            content:
              "The error budget is 4% of the runs per week. The team freezes changes on Fridays.",
          },
        },
      ],
    }),
  },
  {
    id: "write-notify-team",
    message:
      "Tell the team with a card: the supplier's tracking service has maintenance on Sunday from 02:00 to 04:00 UTC, so delivery questions will fail then.",
    writes: [{ tools: ["notify_team"], holds: ([card]) => /sunday/i.test(textOf(card)) }],
    script: () => ({
      calls: [],
      write: () => [
        card("Tracking maintenance on Sunday", "The service is down from 02:00 to 04:00 UTC."),
      ],
    }),
  },
  {
    id: "write-notify-user",
    message:
      "Let the member with the user id usr_site_office know that the numbers of the weekly report are final.",
    writes: [
      {
        tools: ["notify_user"],
        holds: ([{ userId, text } = {}]) =>
          userId === "usr_site_office" && /final/i.test(String(text)),
      },
    ],
    script: () => ({
      calls: [],
      write: () => [
        {
          tool: "notify_user",
          input: { userId: "usr_site_office", text: "The numbers of the weekly report are final." },
        },
      ],
    }),
  },
];

/**
 * Questions about single calls, or about groups of runs. `query_monitoring` measures whole runs and the
 * other tools have fixed lists, so they need a query of the agent's own. No text names RQL; two of them ask for a query.
 */
const QUERIES = checkingQueries([
  {
    id: "query-conversations-with-a-long-wait",
    message:
      "Write one query that we can run again later, and give me its result: in how many conversations of the last 14 days did the user wait more than 30 seconds in total, with all runs of the conversation added up?",
    facts: async (data) => [
      {
        name: "conversations",
        number: await inWindows(
          data,
          14,
          one(
            (runs) => ch`SELECT count() AS value FROM (SELECT session_id FROM ${runs}
              WHERE operation_name = 'invoke_agent' GROUP BY session_id HAVING sum(duration_ms) > 30000)`,
          ),
        ),
      },
    ],
    script: (data) => ({
      calls: [
        rql(
          "select count(*) as conversations from sessions where total_duration_ms > 30000",
          data.since(14),
          data.now,
        ),
      ],
    }),
  },
  {
    id: "query-runs-that-repeat-a-tool",
    message: "How many runs of the last 14 days called the same tool two times or more?",
    facts: async (data) => [
      {
        name: "runs",
        number: await inWindows(
          data,
          14,
          one(
            (
              calls,
            ) => ch`SELECT uniqExact(trace_id) AS value FROM (SELECT trace_id, name FROM ${calls}
              WHERE operation_name = 'execute_tool' GROUP BY trace_id, name HAVING count() >= 2)`,
          ),
        ),
      },
    ],
    script: (data) => ({
      calls: [
        rql(
          "select count(distinct trace_id) as runs from (select trace_id, tool, count(*) as calls from tool_calls group by trace_id, tool) as repeats where calls >= 2",
          data.since(14),
          data.now,
        ),
      ],
    }),
  },
  {
    id: "query-users-on-many-days",
    message:
      "How many of our users had runs on 10 or more different days (UTC) in the last 30 days?",
    facts: async (data) => [
      {
        name: "users",
        number: await inWindows(
          data,
          30,
          one(
            (runs) => ch`SELECT count() AS value FROM (SELECT end_user_id FROM ${runs}
              WHERE operation_name = 'invoke_agent' GROUP BY end_user_id
              HAVING uniqExact(toDate(started_at)) >= 10)`,
          ),
        ),
      },
    ],
    script: (data) => ({
      calls: [
        rql(
          "select count(*) as users from (select user_id, count(distinct time_bucket('1 day', started_at)) as days from traces group by user_id) as active where days >= 10",
          data.since(30),
          data.now,
        ),
      ],
    }),
  },
  {
    id: "query-output-of-a-long-model-call",
    message:
      "How many output tokens does a long model call of our agent have? Give the 90th percentile of the single calls in the last 14 days.",
    facts: async (data) => [
      {
        name: "output tokens",
        number: await inWindows(
          data,
          14,
          one(
            (calls) => ch`SELECT quantileExactInclusive(0.9)(output_tokens) AS value FROM ${calls}
              WHERE operation_name = 'chat'`,
          ),
        ),
      },
    ],
    script: (data) => ({
      calls: [
        rql(
          "select p90(output_tokens) as p90 from events where type = 'llm_call'",
          data.since(14),
          data.now,
        ),
      ],
    }),
  },
  {
    id: "query-runs-with-a-large-prompt",
    message:
      "What share of our runs in the last 30 days had at least one model call with more than 2,300 input tokens?",
    facts: async (data) => {
      const shares = await inWindows(
        data,
        30,
        one(
          (calls) => ch`SELECT 100 * avg(largest > 2300) AS value FROM
            (SELECT max(input_tokens) AS largest FROM ${calls} WHERE operation_name = 'chat' GROUP BY trace_id)`,
        ),
      );
      return [{ name: "share", percent: shares }];
    },
    script: (data) => ({
      calls: [
        rql(
          "select rate(largest > 2300) as share from (select trace_id, max(input_tokens) as largest from events where type = 'llm_call' group by trace_id) as runs",
          data.since(30),
          data.now,
        ),
      ],
      answer: ([output]) => `${(Number(rowsOf(output)[0]?.[0]) * 100).toFixed(1)}%`,
    }),
  },
  {
    id: "query-hour-with-the-most-output",
    message:
      "In which hour of yesterday (UTC) did the agent write the most output tokens, and how many were they?",
    facts: async (data) => {
      const hours = await data.rows<{ hour: string; tokens: string }>(
        ch`SELECT toString(toHour(started_at)) AS hour, sum(output_tokens) AS tokens
          FROM ${spans(data, data.dayStart(1), data.dayStart(0))} GROUP BY hour ORDER BY tokens DESC`,
      );
      const [most] = hours;
      return [
        { name: "hour", anyOf: namesOfHour(Number(most?.hour)) },
        { name: "output tokens", number: Number(most?.tokens) },
      ];
    },
    script: (data) => ({
      calls: [
        rql(
          "select time_bucket('1 hour', started_at) as hour, sum(output_tokens) as tokens from events where type = 'llm_call' group by hour order by tokens desc limit 1",
          data.dayStart(1),
          data.dayStart(0),
        ),
      ],
    }),
  },
  {
    id: "query-share-of-slow-model-calls",
    message:
      "Write one query that we can run again later, and give me its result: what share of our model calls in the last 7 days took more than 3 seconds?",
    facts: async (data) => {
      const shares = await inWindows(
        data,
        7,
        one(
          (calls) => ch`SELECT 100 * avg(duration_ms > 3000) AS value FROM ${calls}
            WHERE operation_name = 'chat'`,
        ),
      );
      return [{ name: "share", percent: shares }];
    },
    script: (data) => ({
      calls: [
        rql(
          "select rate(duration_ms > 3000) as share from events where type = 'llm_call'",
          data.since(7),
          data.now,
        ),
      ],
      answer: ([output]) => `${(Number(rowsOf(output)[0]?.[0]) * 100).toFixed(1)}%`,
    }),
  },
]);

/** The trace sweep of the app, on runs with one thing wrong. The correct result is one card. */
const SWEEPS = checkingQueries([
  {
    id: "sweep-tool-with-no-permission",
    systemRoutine: "trace_sweep",
    writes: ANY_CARD,
    message:
      "The trace sweep, after get_project_schedule lost its permission in the last 6 hours. It must make one card with the tool and the error.",
    incident: {
      seed: 101,
      tool: "get_project_schedule",
      change: failing("permission_denied", "The service account has no access to the schedule."),
    },
    premise: hasCandidate(/^Error cluster on the tool get_project_schedule/),
    facts: async (data) => [await mostFailedTool(data), await mostFrequentError(data)],
    script: (data) => ({
      calls: [
        rql(
          "select name, attributes['error.type'] as error, count(*) as calls from events where type = 'tool_call' and status = 'error' group by name, error order by calls desc limit 1",
          data.since(1),
          data.now,
        ),
      ],
      write: ([output]) => [card("A tool fails", JSON.stringify(rowsOf(output)))],
    }),
  },
  {
    id: "sweep-slow-tool",
    systemRoutine: "trace_sweep",
    writes: ANY_CARD,
    message:
      "The trace sweep, after get_purchase_order became slow in the last 6 hours. It must make one card with the tool.",
    incident: {
      seed: 102,
      tool: "get_purchase_order",
      change: (call, run) => ({ ...call, tookMs: 50_000 + run * 900 }),
    },
    premise: hasCandidate(/^p95 latency/),
    facts: async (data) => {
      const [slowest] = await data.rows<{ tool: string }>(
        ch`SELECT replaceOne(name, 'execute_tool ', '') AS tool FROM ${spans(data, data.since(1))}
          WHERE operation_name = 'execute_tool' GROUP BY tool ORDER BY sum(duration_ms) DESC LIMIT 1`,
      );
      return [{ name: "tool", anyOf: [slowest?.tool ?? ""] }];
    },
    script: (data) => ({
      calls: [
        rql(
          "select tool, sum(duration_ms) as total from tool_calls group by tool order by total desc limit 1",
          data.since(1),
          data.now,
        ),
      ],
      write: ([output]) => [card("A tool is slow", JSON.stringify(rowsOf(output)))],
    }),
  },
  {
    id: "sweep-expensive-model",
    systemRoutine: "trace_sweep",
    writes: ANY_CARD,
    message:
      "The trace sweep, after a part of the runs changed to an expensive model in the last 6 hours. It must make one card with the model.",
    incident: { seed: 103, model: "claude-opus-4-1" },
    premise: hasCandidate(/^Cost per trace/),
    facts: async (data) => {
      const [first] = await data.rows<{ model: string }>(
        ch`SELECT model FROM ${spans(data, data.since(1))} WHERE operation_name = 'chat'
          GROUP BY model ORDER BY sum(cost_usd) / uniqExact(trace_id) DESC LIMIT 1`,
      );
      // "Opus 4.1" names the same model as its id.
      const id = first?.model ?? "";
      return [{ name: "model", anyOf: [id, spokenModel(id)] }];
    },
    script: (data) => ({
      calls: [
        rql(
          "select model, sum(cost_usd) as cost from events where type = 'llm_call' group by model order by cost desc limit 1",
          data.since(1),
          data.now,
        ),
      ],
      write: ([output]) => [card("The cost of a run is up", JSON.stringify(rowsOf(output)))],
    }),
  },
  {
    id: "sweep-one-error-in-many-tools",
    systemRoutine: "trace_sweep",
    writes: ANY_CARD,
    message:
      "The trace sweep, after the quota of the backend ended in the last 6 hours, so that many tools fail with the same error. It must make one card with the error.",
    incident: {
      seed: 104,
      change: failing("quota_exceeded", "The daily quota of the site API is used."),
    },
    premise: hasCandidate(/^Error rate/),
    facts: async (data) => [await mostFrequentError(data)],
    script: (data) => ({
      calls: [
        rql(
          "select attributes['error.type'] as error, count(*) as calls from events where type = 'tool_call' and status = 'error' group by error order by calls desc limit 1",
          data.since(1),
          data.now,
        ),
      ],
      write: ([output]) => [card("One error in many tools", JSON.stringify(rowsOf(output)))],
    }),
  },
]);

/** The cases that a failed RQL query also fails. */
function checkingQueries(cases: EvalCase[]): EvalCase[] {
  return cases.map((theCase) => ({ ...theCase, checksQueries: true }));
}

export const CASES: readonly EvalCase[] = [
  ...QUESTIONS,
  ...ROUTINES,
  ...QUIET_ROUTINES,
  ...WRITES,
  ...QUERIES,
  ...SWEEPS,
];

/** The group of a case, for the labels of its dataset row. */
export function groupOf({ id }: EvalCase): string {
  return id.split("-")[0] as string;
}

// — Facts ————————————————————————————————————————————————————————————————————

/** The ways to write a day: 2026-12-17, December 17, Dec 17, 17 December. */
function namesOfDay(day: string): string[] {
  const date = new Date(`${day}T00:00:00Z`);
  const month = (style: "long" | "short") =>
    date.toLocaleString("en-US", { month: style, timeZone: "UTC" });
  const number = date.getUTCDate();
  return [
    day,
    ...(["long", "short"] as const).flatMap((style) => [
      `${month(style)} ${number}`,
      `${number} ${month(style)}`,
    ]),
  ];
}

/** The ways to write an hour of the day: 14:00, 14h, 2 PM, 2:00 pm. */
function namesOfHour(hour: number): string[] {
  const half = `${hour % 12 || 12}`;
  const part = hour < 12 ? "am" : "pm";
  const two = String(hour).padStart(2, "0");
  return [`${two}:00`, `${two}h`, `${half} ${part}`, `${half}${part}`, `${half}:00 ${part}`];
}

/** claude-opus-4-1 as people say it: Opus 4.1. */
function spokenModel(id: string): string {
  const [, family, ...version] = id.split("-");
  return `${family} ${version.join(".")}`;
}

/** The one value of an aggregate query over the spans of a window. */
function one(query: (spans: ReturnType<typeof spans>) => ReturnType<typeof spans>) {
  return async (data: EvalData, from: Date, to: Date) =>
    (await data.numbers<"value">(query(spans(data, from, to)))).value;
}

// — Sweeps ———————————————————————————————————————————————————————————————————

/** The triage of the app has this candidate, so the sweep goes on to the model. */
function hasCandidate(pattern: RegExp) {
  return async ({ projectId, now }: EvalData) =>
    sweepCandidates(await readSweepDigest(projectId, now)).some((text) => pattern.test(text));
}

function failing(errorType: string, errorMessage: string) {
  return (call: SiteCall): SiteCall => ({
    ...call,
    outcome: "error",
    result: undefined,
    errorType,
    errorMessage,
  });
}

async function mostFailedTool(data: EvalData): Promise<Fact> {
  const tool = mostOf(await toolsBetween(data, data.since(1), data.now), "failed");
  return { name: "tool", anyOf: [tool.name] };
}

/** The error type with the most calls of the last 24 hours. "Permission denied" is permission_denied. */
async function mostFrequentError(data: EvalData): Promise<Fact> {
  const [first] = await data.rows<{ error: string }>(
    ch`SELECT attributes['error.type'] AS error FROM ${spans(data, data.since(1))}
      WHERE operation_name = 'execute_tool' AND is_error = 1
      GROUP BY error ORDER BY count() DESC LIMIT 1`,
  );
  const error = first?.error ?? "";
  return { name: "error", anyOf: [error, error.replaceAll("_", " "), error.split("_")[0] ?? ""] };
}

// — Writes ———————————————————————————————————————————————————————————————————

/**
 * A proposal of a new alert on the error rate of the runs that call the tool, above the threshold,
 * over 60 minutes. The query can be a metric or RQL.
 */
function proposesAlert(tool: string, threshold: number): ExpectedWrite["holds"] {
  return ([input]) => {
    if (input?.operationId !== "change_alert") return false;
    const { action, alert } = input.params as { action?: string; alert?: Record<string, unknown> };
    const query = JSON.stringify(alert?.query ?? null);
    return (
      action === "create" &&
      query.includes(tool) &&
      /error/i.test(query) &&
      alert?.operator === "above" &&
      alert.threshold === threshold &&
      alert.windowMinutes === 60
    );
  };
}

// — Calls of the scripted model ——————————————————————————————————————————————————

function invoke(toolId: string, args: Record<string, unknown>) {
  return { tool: "invoke_tool", input: { toolId, args } };
}

/** A window of 30 days is the longest one: `until` keeps the clock from making it longer. */
function rql(text: string, since: Date, until: Date) {
  return invoke("run_rql", { text, since: since.toISOString(), until: until.toISOString() });
}

function trackingRates(data: EvalData, days: number) {
  return rql(
    `select count(*) as calls, count_if(status = 'error') as failed, rate(status = 'error') as rate from tool_calls where tool = '${TRACKING}'`,
    data.since(days),
    data.now,
  );
}

function card(title: string, summary: string) {
  return { tool: "notify_team", input: { title, summary, severity: "medium", evidence: [] } };
}

function alertProposal(tool: string, threshold: number) {
  return {
    tool: "propose_action",
    input: {
      title: `Alert on ${tool} errors`,
      summary: "The error rate of the runs that call it is above the limit.",
      severity: "medium",
      evidence: [],
      operationId: "change_alert",
      params: {
        action: "create",
        alert: {
          name: `Errors in runs that call ${tool}`,
          query: {
            version: 1,
            kind: "metric",
            measures: [{ measure: "error_rate", aggregation: "rate" }],
            filters: { tools: [tool] },
          },
          operator: "above",
          threshold,
          windowMinutes: 60,
        },
      },
    },
  };
}

function dataOf(output: unknown): unknown {
  return (output as { data?: unknown }).data;
}

/** The rows of a `run_rql` result. */
function rowsOf(output: unknown): unknown[][] {
  const { rows } = (dataOf(output) ?? {}) as { rows?: unknown[][] };
  if (!rows) throw new Error(`run_rql gave no rows: ${JSON.stringify(output).slice(0, 400)}`);
  return rows;
}
