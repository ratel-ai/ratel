import { sql } from "drizzle-orm";
import { createDrizzleMemoryStore } from "@/lib/agents/memory/store";
import { ch } from "@/lib/platform/clickhouse/read-sql";
import { getDb } from "@/lib/platform/db/client";
import type { ExpectedWrite, Fact } from "./checks";
import { type EvalData, spans } from "./data";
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
        { name: "tool", first: [tool.name], among: namesOf(windows[0] as ToolRow[]) },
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
        { name: "tool", first: [tool.name], among: namesOf(windows[0] as ToolRow[]) },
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
      return [{ name: "tools", first: never, among: [...never, ...called] }];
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
          GROUP BY user ORDER BY runs DESC`,
      );
      return [
        { name: "user", first: [users[0]?.user ?? ""], among: users.map(({ user }) => user) },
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
      {
        name: "runs of the 7 days before",
        number: [
          await runsBetween(data, data.since(14), data.since(7)),
          await runsBetween(data, data.dayStart(14), data.dayStart(7)),
          await runsBetween(data, data.dayStart(13), data.dayStart(6)),
        ],
      },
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

export const CASES: readonly EvalCase[] = [...QUESTIONS, ...ROUTINES, ...QUIET_ROUTINES, ...WRITES];

/** The group of a case, for the labels of its dataset row. */
export function groupOf({ id }: EvalCase): string {
  return id.split("-")[0] as string;
}

// — Facts ————————————————————————————————————————————————————————————————————

type ToolRow = { name: string; calls: number; failed: number };

/** Reads a value over the runs that started in [from, to). */
type Between<T> = (data: EvalData, from: Date, to: Date) => Promise<T>;

/**
 * A value over "the last N days" in each reading that a person accepts: N times 24 hours (the
 * first one), or whole UTC days, with today as one more day, as one of the N, or not at all.
 */
function inWindows<T>(data: EvalData, days: number, read: Between<T>): Promise<T[]> {
  return Promise.all([
    read(data, data.since(days), data.now),
    read(data, data.dayStart(days), data.now),
    read(data, data.dayStart(days - 1), data.now),
    read(data, data.dayStart(days), data.dayStart(0)),
  ]);
}

const runsBetween: Between<number> = async (data, from, to) =>
  (await data.numbers(ch`SELECT uniqExact(trace_id) AS runs FROM ${spans(data, from, to)}`)).runs;

const costBetween: Between<number> = async (data, from, to) =>
  (await data.numbers(ch`SELECT sum(cost_usd) AS cost FROM ${spans(data, from, to)}`)).cost;

const costOfDay = (data: EvalData, daysAgo: number) =>
  costBetween(data, data.dayStart(daysAgo), data.dayStart(daysAgo - 1));

/** The number of runs that took more than `ms`. */
function slowRuns(ms: number): Between<number> {
  return async (data, from, to) =>
    (
      await data.numbers(ch`SELECT count() AS runs FROM ${spans(data, from, to)}
        WHERE operation_name = 'invoke_agent' AND duration_ms > ${ms}`)
    ).runs;
}

/** The calls of each tool, and those that failed. */
const toolsBetween: Between<ToolRow[]> = async (data, from, to) => {
  const rows = await data.rows<ToolRow>(
    ch`SELECT replaceOne(name, 'execute_tool ', '') AS name, count() AS calls, countIf(is_error = 1) AS failed
      FROM ${spans(data, from, to)} WHERE operation_name = 'execute_tool' GROUP BY name`,
  );
  return rows.map(({ name, calls, failed }) => ({
    name,
    calls: Number(calls),
    failed: Number(failed),
  }));
};

function mostOf(tools: readonly ToolRow[], count: "calls" | "failed"): ToolRow {
  const [first, second] = [...tools].sort((a, b) => b[count] - a[count]);
  if (!first || first[count] === second?.[count]) {
    throw new Error(`No tool has the most ${count}: build the image with another seed.`);
  }
  return first;
}

function find(tools: readonly ToolRow[], name: string): ToolRow {
  return tools.find((tool) => tool.name === name) ?? { name, calls: 0, failed: 0 };
}

const namesOf = (tools: readonly ToolRow[]) => tools.map(({ name }) => name);
const rateOf = ({ calls, failed }: ToolRow) => (calls === 0 ? 0 : failed / calls);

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
