import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClosedTurn } from "@/lib/ledger/closed-turns";
import { TimeBudgetError } from "@/lib/ledger/turn-pages";
import { OUTCOME_RULE_VERSION } from "@/lib/readings/trace-signals/outcomes/kinds";
import type { SessionTurn } from "@/lib/readings/trace-signals/outcomes/read";
import type {
  SessionOutcomeRowDraft,
  TurnOutcomeRowDraft,
} from "@/lib/readings/trace-signals/outcomes/rows";
import { type OutcomeRunDeps, recordOutcomes } from "@/lib/readings/trace-signals/outcomes/run";
import type { RunEndings, TurnResultRow } from "@/lib/readings/trace-signals/outcomes/run-queries";
import { outcomeLines, storedOutcomesOf } from "@/lib/readings/trace-signals/outcomes/summary";
import { fresh, signalTurns } from "@/lib/readings/trace-signals/signals/test-fixtures";
import type { SignalTurn } from "@/lib/readings/trace-signals/signals/types";
import type { RunBasis } from "@/lib/readings/trace-signals/workflows/run-basis";

const WINDOW = { start: new Date("2020-01-01T00:00:00Z"), end: new Date("2100-01-01T00:00:00Z") };
const BASIS: RunBasis = { basis: "all", blocked: null, excludedRuns: 0, since: null, mixed: false };

/** The error message of every failed call of `tool`, keyed by the event the step points at. Invented messages. */
function messages(
  turns: readonly SignalTurn[],
  byTool: Record<string, string>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const turn of turns) {
    for (const step of turn.steps) {
      const message = step.outcome === "error" && step.targetId ? byTool[step.targetId] : undefined;
      if (message !== undefined) out.set(step.endTraceEventId ?? step.traceEventId, message);
    }
  }
  return out;
}

interface Store {
  turnRows: Map<string, TurnOutcomeRowDraft>;
  sessionRows: Map<string, SessionOutcomeRowDraft>;
  writes: number;
}

function harness(
  turns: readonly SignalTurn[],
  over: Partial<OutcomeRunDeps> & {
    errors?: ReadonlyMap<string, string>;
    basis?: Partial<RunBasis>;
  } = {},
) {
  const store: Store = { turnRows: new Map(), sessionRows: new Map(), writes: 0 };
  const errors = over.errors ?? new Map<string, string>();
  const ordered = [...turns].sort(
    (a, b) => a.endedAt.getTime() - b.endedAt.getTime() || (a.id < b.id ? -1 : 1),
  );
  const deps: OutcomeRunDeps = {
    listPage: async (_projectId, range, _db, limit = 500) => {
      const from = range.after ? ordered.findIndex((turn) => turn.id === range.after!.id) + 1 : 0;
      const page = ordered.slice(from, from + limit);
      const last = page.at(-1);
      return {
        // Owned: the ledger's page types `endedBy` as present; the fixtures leave it out.
        turns: page as ClosedTurn[],
        next: last ? { endedAtRaw: last.endedAt.toISOString(), id: last.id } : null,
      };
    },
    loadBasis: async () => ({ ...BASIS, ...over.basis }),
    loadErrors: async (_projectId, ids) =>
      new Map(ids.flatMap((id) => (errors.has(id) ? [[id, errors.get(id)!] as const] : []))),
    replaceTurnRows: async (_projectId, _range, rows) => {
      store.writes += 1;
      const sessions = new Set([...store.turnRows.values(), ...rows].map((row) => row.sessionId));
      const inWindow = new Set(ordered.map((turn) => turn.id));
      for (const id of [...store.turnRows.keys()]) if (inWindow.has(id)) store.turnRows.delete(id);
      for (const row of rows) store.turnRows.set(row.turnId, row);
      return { written: rows.length, sessions: [...sessions].sort() };
    },
    loadSessionTurns: async (_projectId, ids) => {
      const out = new Map<string, SessionTurn[]>();
      for (const row of store.turnRows.values()) {
        if (!ids.includes(row.sessionId)) continue;
        out.set(row.sessionId, [
          ...(out.get(row.sessionId) ?? []),
          { ...row, streaks: row.failures.length },
        ]);
      }
      return out;
    },
    replaceSessionRows: async (_projectId, ids, rows) => {
      for (const id of ids) store.sessionRows.delete(id);
      for (const row of rows) store.sessionRows.set(row.sessionId, row);
      return rows.length;
    },
    now: () => new Date(1_000),
    timeBudgetMs: 60_000,
    startedAt: 0,
    pageSize: 500,
    ...over,
  };
  return { store, deps, run: () => recordOutcomes("project", { window: WINDOW }, deps) };
}

/** Five runs, each its own session: fixed on the next try, switched, gave up, searched and found nothing, clean. */
function fiveTurns(): SignalTurn[] {
  return signalTurns([
    fresh({ session: "fixed" })
      .invoke("create_invoice")
      .error("create_invoice")
      .invoke("create_invoice"),
    fresh({ session: "switched" })
      .invoke("find_invoice")
      .error("find_invoice")
      .invoke("list_invoices"),
    fresh({ session: "gave-up" })
      .search(["send_invoice"])
      .invoke("send_invoice")
      .error("send_invoice"),
    fresh({ session: "searched" }).search([]),
    fresh({ session: "clean" }).search(["a"]).invoke("a"),
  ]);
}

const MESSAGES = {
  create_invoice: "validation_failed",
  find_invoice: "Invoice not found",
  send_invoice: "operation_failed",
};

test("the words and later calls of a search are loaded only for turns that ran nothing after it, and later calls only where sessions are one person's", async () => {
  const turns = signalTurns([
    fresh({ session: "open" }).search(["create_task"], { query: "delete task" }),
    fresh({ session: "ran" }).search(["create_task"]).invoke("create_task"),
  ]);
  const event = turns[0]!.steps[0]!.traceEventId;
  const asked: unknown[] = [];
  const deps = {
    loadSearchQueries: async (_projectId: string, ids: readonly string[]) => {
      asked.push(ids);
      return new Map([[event, "delete task"]]);
    },
    loadLastCalls: async (_projectId: string, ids: readonly string[]) => {
      asked.push(ids);
      return new Map<string, Map<string, Date>>();
    },
  };
  const trusted = harness(turns, deps);
  assert.equal((await trusted.run()).stored.unmetSearches, 1);
  assert.deepEqual(asked.splice(0), [[event], ["open"]]);

  const mixed = harness(turns, { ...deps, basis: { mixed: true } });
  assert.equal((await mixed.run()).stored.unmetSearches, 0);
  assert.deepEqual(asked.splice(0), [[event]]);

  const none = harness([turns[1]!], deps);
  await none.run();
  assert.deepEqual(asked, []);
});

test("a streak takes its most common cause; an unknown message is other, a missing one is unread", async () => {
  const turns = signalTurns([
    fresh({ session: "mixed" })
      .invoke("a")
      .error("a")
      .invoke("a")
      .error("a")
      .invoke("a")
      .error("a"),
    fresh({ session: "odd" }).invoke("b").error("b"),
    fresh({ session: "gone" }).invoke("c").error("c"),
  ]);
  const errors = messages(turns, { b: "Something odd happened" });
  const failed = turns[0]!.steps
    .filter((step) => step.outcome === "error")
    .map((step) => step.endTraceEventId ?? step.traceEventId);
  ["Record not found", "validation_failed", "validation_failed"].forEach((message, i) => {
    errors.set(failed[i]!, message);
  });
  const { store, run } = harness(turns, { errors });
  const { stored } = await run();

  const bySession = new Map([...store.turnRows.values()].map((row) => [row.sessionId, row]));
  assert.deepEqual(
    [bySession.get("mixed")?.cause, bySession.get("mixed")?.failures[0]?.errors],
    ["bad_arguments", 3],
  );
  assert.deepEqual([bySession.get("odd")?.cause, bySession.get("odd")?.errorsUnread], ["other", 0]);
  assert.deepEqual(
    [
      bySession.get("gone")?.cause,
      bySession.get("gone")?.errorsUnread,
      bySession.get("gone")?.followed,
    ],
    [null, 1, "nothing_followed"],
  );
  assert.deepEqual(stored.causes, {
    bad_arguments: 2,
    wrong_reference: 1,
    tool_fault: 0,
    not_allowed: 0,
    other: 1,
  });
  assert.deepEqual([stored.failedCalls, stored.errorsUnread, stored.otherShapes], [5, 1, 1]);
});

test("out of time: the walk stops and nothing is written", async () => {
  const turns = fiveTurns();
  // Two pages; the clock is past the budget when the first page is done.
  const { store, run } = harness(turns, {
    pageSize: 3,
    now: () => new Date(10_000),
    timeBudgetMs: 5_000,
  });
  await assert.rejects(run(), TimeBudgetError);
  assert.equal(store.writes, 0);
  assert.equal(store.turnRows.size, 0);
});

test("sessions that are not one user's: turns are read, sessions are not folded", async () => {
  const turns = fiveTurns();
  const { store, run } = harness(turns, {
    errors: messages(turns, MESSAGES),
    basis: { mixed: true },
  });
  const { stored } = await run();
  assert.deepEqual(
    [stored.turns, stored.sessions, stored.openRequests, stored.trust.sessions],
    [5, 0, 0, false],
  );
  assert.equal(store.turnRows.size, 5);
  assert.equal(store.sessionRows.size, 0);
});

test("a session is folded from every stored turn row, the ones before the window included", async () => {
  const [turn] = signalTurns([fresh({ session: "long" }).invoke("a").error("a")]);
  const { store, run } = harness([turn!]);
  const earlier: TurnOutcomeRowDraft = {
    turnId: "turn-before-window",
    sessionId: "long",
    startedAt: new Date(turn!.startedAt.getTime() - 3_600_000),
    endedAt: new Date(turn!.startedAt.getTime() - 3_500_000),
    cause: null,
    followed: null,
    failures: [],
    okCalls: 2,
    failedCalls: 0,
    errorsUnread: 0,
    unmetSearches: 1,
    catalogListings: 0,
  };
  store.turnRows.set(earlier.turnId, earlier);
  await run();
  const session = store.sessionRows.get("long");
  assert.deepEqual(
    [
      session?.turnCount,
      session?.firstTurnId,
      session?.lastTurnId,
      session?.frictionCount,
      session?.openRequest,
    ],
    [2, "turn-before-window", turn!.id, 2, true],
  );
});

test("the stored counts read back and print as lines, counts only", async () => {
  const turns = fiveTurns();
  const { run } = harness(turns, {
    errors: messages(turns, { ...MESSAGES, send_invoice: "Something odd happened" }),
  });
  const { stored } = await run();
  assert.deepEqual(storedOutcomesOf({ outcomes: JSON.parse(JSON.stringify(stored)) }), stored);
  assert.equal(storedOutcomesOf({}), null);
  assert.equal(storedOutcomesOf({ outcomes: { version: 2 } }), null);
  assert.deepEqual(outcomeLines(stored), [
    `outcomes: 5 turns and 5 sessions read (rules v${OUTCOME_RULE_VERSION}, no model: no Sage key)`,
    "failed calls 3 by cause: bad arguments 1, wrong reference 1, tool fault 0, not allowed 0, other 1 in 1 unknown shape; 0 without a readable message",
    "failure streaks 3: fixed on the next try 1, fixed after a detour 0, switched tool 1, nothing followed 1",
    "searches no tool fits 1, catalog listings 0, sessions left with an open request 2",
    "turn results: completed 3, completed wrong 0, failed 2, refused 0; said done over an error 0",
    "session outcomes: resolved cleanly 1, resolved after friction 2, gave up 1, blocked 1, escalated 0 (5 from the trace alone)",
  ]);
  // A run stored before the fusion reads back with its counts at zero.
  const { fusion: _fusion, ...older } = stored;
  assert.deepEqual(storedOutcomesOf({ outcomes: older })?.fusion, {
    results: { completed: 0, completed_wrong: 0, failed: 0, refused: 0 },
    falseCompletions: 0,
    sessions: {
      resolved_clean: 0,
      resolved_after_friction: 0,
      gave_up: 0,
      blocked: 0,
      escalated: 0,
    },
    ruleOnlySessions: 0,
  });
});

// ---- Runs that ended without an answer (sessionIssues) ------------

/** OpenTelemetry runs whose one call worked: the first was cut off before the model answered, the last stopped at its output limit. */
function twoRuns(): SignalTurn[] {
  return signalTurns([
    fresh({ session: "cut" }).invoke("match_site"),
    fresh({ session: "answered" }).invoke("match_site"),
    fresh({ session: "limit" }).invoke("match_site"),
  ]).map((turn) => ({ ...turn, lane: "otlp", turnKey: `otlp:trace-${turn.sessionId}` }));
}

const RUN_ENDINGS: ReadonlyMap<string, RunEndings> = new Map([
  [
    "trace-cut",
    {
      failed: false,
      calls: [
        { at: 0, finishReason: "tool-calls", outputTokens: 40, failed: false },
        { at: 9, finishReason: null, outputTokens: null, failed: false },
      ],
    },
  ],
  [
    "trace-limit",
    {
      failed: false,
      calls: [
        { at: 0, finishReason: "tool-calls", outputTokens: 40, failed: false },
        { at: 9, finishReason: "length", outputTokens: 4096, failed: false },
      ],
    },
  ],
  [
    "trace-answered",
    {
      failed: false,
      calls: [
        { at: 0, finishReason: "tool-calls", outputTokens: 40, failed: false },
        { at: 9, finishReason: "stop", outputTokens: 80, failed: false },
      ],
    },
  ],
]);

function noAnswerHarness(over: Partial<OutcomeRunDeps> = {}) {
  const turns = twoRuns();
  const written: TurnResultRow[] = [];
  const asked: string[][] = [];
  const { deps, run } = harness(turns, {
    loadRunEndings: async (_projectId, traceIds) => {
      asked.push([...traceIds].sort());
      return RUN_ENDINGS;
    },
    writeTurnResults: async (_projectId, rows) => {
      written.push(...rows);
    },
    ...over,
  });
  const resultOf = (session: string) => {
    const id = turns.find((turn) => turn.sessionId === session)!.id;
    const row = written.find((one) => one.turnId === id)!;
    return [row.result, row.cause];
  };
  return { deps, run, asked, resultOf };
}

test("with the reading on, a run that ended without an answer failed with no_answer, read once for the window", async () => {
  const { run, asked, resultOf } = noAnswerHarness({ endingsSwitch: async () => true });
  const { stored } = await run();
  assert.deepEqual(asked, [["trace-answered", "trace-cut", "trace-limit"]]);
  assert.deepEqual(resultOf("cut"), ["failed", "no_answer"]);
  assert.deepEqual(resultOf("limit"), ["failed", "answer_cut"]);
  assert.deepEqual(resultOf("answered"), ["completed", null]);
  assert.equal(stored.fusion.endingTurns?.no_answer, 1);
  assert.equal(stored.fusion.endingTurns?.answer_cut, 1);
  // Causes no reader produces yet are read and counted at zero.
  assert.equal(stored.fusion.endingTurns?.hidden_error, 0);
  assert.deepEqual(stored.fusion.results, {
    completed: 1,
    completed_wrong: 0,
    failed: 2,
    refused: 0,
  });
});

test("with the switch off, nothing is loaded and the calls decide, as before", async () => {
  const { run, asked, resultOf } = noAnswerHarness({ endingsSwitch: async () => false });
  const { stored } = await run();
  assert.deepEqual(asked, []);
  assert.deepEqual(resultOf("cut"), ["completed", null]);
  assert.equal(stored.fusion.endingTurns, undefined);
});

test("a run with an error is not read as one without an answer", async () => {
  const failed = new Map(RUN_ENDINGS);
  failed.set("trace-cut", { ...RUN_ENDINGS.get("trace-cut")!, failed: true });
  const { run, resultOf } = noAnswerHarness({ loadRunEndings: async () => failed });
  const { stored } = await run();
  assert.deepEqual(resultOf("cut"), ["completed", null]);
  assert.equal(stored.fusion.endingTurns?.no_answer, 0);
});

test("a switch or a read that fails leaves the rule results, and the reading goes on", async () => {
  for (const over of [
    { endingsSwitch: async () => Promise.reject(new Error("flag service down")) },
    { loadRunEndings: async () => Promise.reject(new Error("read timed out")) },
  ] satisfies Partial<OutcomeRunDeps>[]) {
    const { run, resultOf } = noAnswerHarness(over);
    const { stored } = await run();
    assert.deepEqual(resultOf("cut"), ["completed", null]);
    assert.equal(stored.fusion.endingTurns, undefined);
  }
});

// ---- How the person took a turn, from the next reply --------------

/** Two turns of one session, the second with `replies.second`; the reaction written on the first. */
async function reactionOnFirst(
  replies: { own: string; scope?: string },
  secondFailed: boolean,
): Promise<string | null | undefined> {
  const first = fresh({ session: "chat" }).invoke("get_order");
  const second = fresh({ after: first, gapMs: 3_600_000 }).invoke("track_order");
  if (secondFailed) second.error("track_order");
  const turns = signalTurns([first, second]);
  assert.equal(turns.length, 2);
  const written = new Map<string, string | null>();
  const { run } = harness(turns, {
    loadReplyTexts: async () => new Map([[turns[1]!.id, replies.own]]),
    ...(replies.scope
      ? { loadNextScopeReplies: async () => new Map([[turns[0]!.id, replies.scope!]]) }
      : {}),
    writeReplyReactions: async (_projectId, rows) => {
      for (const row of rows) written.set(row.turnId, row.reaction);
    },
  });
  await run();
  return written.get(turns[0]!.id);
}

test("an apology for the reply's own failed call says nothing of the turn before it", async () => {
  const sorry = "I'm sorry, the tracking service didn't respond.";
  assert.equal(await reactionOnFirst({ own: sorry }, true), null);
  assert.equal(await reactionOnFirst({ own: sorry }, false), "corrects");
  assert.equal(
    await reactionOnFirst({ own: "You're right, that was the wrong order." }, true),
    "corrects",
  );
  // The reply of a scope with no call is not about the later turn's failed call.
  assert.equal(
    await reactionOnFirst({ own: "Tracking is down.", scope: "Sorry about that." }, true),
    "corrects",
  );
});

// ---- A failed call in a turn that still answered --------------------

test("a task that ends on a failed side call is unknown with an answer, and failed without one", async () => {
  const read = async (reply: string | null, worked = true) => {
    const builder = fresh({ session: "chat" });
    if (worked) builder.invoke("update_plan");
    const turns = signalTurns([builder.invoke("send_summary").error("send_summary")]);
    let result: string | null = null;
    const tasks: Array<[string, string | null]> = [];
    const { run } = harness(turns, {
      loadReplyTexts: async () => new Map(reply === null ? [] : [[turns[0]!.id, reply]]),
      writeTurnResults: async (_projectId, rows) => {
        result = rows[0]!.result;
      },
      replaceTurnRows: async (_projectId, _range, rows) => ({
        written: rows.length,
        sessions: ["chat"],
      }),
      loadSessionTurns: async () =>
        new Map([
          [
            "chat",
            [
              {
                turnId: turns[0]!.id,
                startedAt: turns[0]!.startedAt,
                endedAt: turns[0]!.endedAt,
                okCalls: worked ? 1 : 0,
                failedCalls: 1,
                streaks: 1,
                unmetSearches: 0,
                catalogListings: 0,
                calls: worked ? 2 : 1,
                result,
                resultSource: "rule",
                cause: "other",
              },
            ],
          ],
        ]),
      replaceTaskRows: async (_projectId, _sessions, rows) => {
        tasks.push(...rows.map((row): [string, string | null] => [row.result, row.reason]));
        return rows.length;
      },
    });
    await run();
    return [result, ...tasks];
  };
  const answer = "The plan is updated. The summary email was refused.";
  assert.deepEqual(await read(answer), ["completed", ["unknown", null]]);
  assert.deepEqual(await read(null), ["failed", ["not_completed", "failed_call"]]);
  assert.deepEqual(await read("  "), ["failed", ["not_completed", "failed_call"]]);
  assert.deepEqual(await read(answer, false), ["failed", ["not_completed", "failed_call"]]);
});

// ---- A record an earlier turn's tool gave --------------------------

test("a record listed on an earlier turn and then not found is a tool fault; without content the cause stays", async () => {
  const first = fresh({ session: "chat" }).invoke("list_tickets");
  const second = fresh({ after: first, gapMs: 3_600_000 }).invoke("get_ticket").error("get_ticket");
  const turns = signalTurns([first, second]);
  const errors = messages(turns, { get_ticket: "404 Not Found: no T-104" });
  const [listing, lookup] = turns.map((turn) => turn.id);
  const contents = new Map([
    [
      listing!,
      {
        ask: "",
        asks: [],
        reply: null,
        calls: [{ name: "list_tickets", args: {}, result: '{"tickets":[{"number":"T-104"}]}' }],
      },
    ],
    [
      lookup!,
      {
        ask: "",
        asks: [],
        reply: null,
        calls: [{ name: "get_ticket", args: { number: "T-104" }, result: null }],
      },
    ],
  ]);
  const read = async (over: Partial<OutcomeRunDeps> & { basis?: Partial<RunBasis> }) => {
    const { store, run } = harness(turns, { errors, ...over });
    const { stored } = await run();
    const row = store.turnRows.get(lookup!)!;
    return [row.cause, row.failures[0]?.cause, stored.causes.tool_fault, stored.fusion.results];
  };
  const results = { completed: 1, completed_wrong: 0, failed: 1, refused: 0 };
  const loadTurnContents = async () => contents;
  assert.deepEqual(await read({ loadTurnContents }), ["tool_fault", "tool_fault", 1, results]);
  const blamed = ["wrong_reference", "wrong_reference", 0, results];
  assert.deepEqual(await read({}), blamed);
  assert.deepEqual(await read({ loadTurnContents: async () => new Map() }), blamed);
  assert.deepEqual(
    await read({ loadTurnContents: async () => Promise.reject(new Error("read timed out")) }),
    blamed,
  );
  // Sessions that mix people: another turn's listing was not given to this agent run.
  assert.deepEqual(await read({ loadTurnContents, basis: { mixed: true } }), blamed);
});

// ---- Follow-ups ----------------------------------------------------

test("a retry after a failed turn is one task with it, whatever a model said of the first part; unread messages keep turns apart", async () => {
  const first = fresh({ session: "chat" }).invoke("get_order").error("get_order");
  const second = fresh({ after: first, gapMs: 3_600_000 }).invoke("get_order");
  const turns = signalTurns([first, second]);
  const read = async (loadFollowUpTurns: OutcomeRunDeps["loadFollowUpTurns"]) => {
    const tasks: Array<[string[], string, string | null]> = [];
    const { run } = harness(turns, {
      loadTaskVerdicts: async () =>
        new Map([[turns[0]!.id, { answer: "not_achieved" as const, probability: 0.99 }]]),
      replaceTaskRows: async (_projectId, _ids, rows) => {
        for (const row of rows) tasks.push([row.turnIds, row.result, row.reason]);
        return rows.length;
      },
      loadFollowUpTurns,
    });
    await run();
    return tasks;
  };
  const [a, b] = turns.map((turn) => turn.id) as [string, string];
  const messages = ["Where is order 91?", "Can you try again?"];
  const joined = await read(async (_projectId, sessions) => {
    assert.deepEqual(sessions, ["chat"]);
    return turns.map((turn, i) => ({
      turnId: turn.id,
      sessionId: turn.sessionId,
      startedAt: turn.startedAt,
      endedAt: turn.endedAt,
      message: messages[i]!,
      afterPause: false,
      searches: 0,
    }));
  });
  assert.deepEqual(joined, [[[a, b], "completed_after_friction", "recovered_call"]]);
  const apart = [
    [[a], "not_completed", "failed_call"],
    [[b], "completed", null],
  ];
  assert.deepEqual(await read(async () => Promise.reject(new Error("read timed out"))), apart);
  assert.deepEqual(await read(undefined), apart);
});
