import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { MAX_SQL_TEXT, QUERY_VERSION, type SqlQuery } from "@/lib/contracts/query";
import type { QueryScope } from "@/lib/synthesis/metrics/catalog";
import { QueryError, runQuery, type SqlResult } from "@/lib/synthesis/metrics/query";
import { inProcessAstParser } from "../adapters/pgsql-ast-parser";
import {
  compileRql,
  describeRqlSchema,
  RQL_LIMITS,
  RQL_VERSION,
  type RqlCompiled,
} from "../compile";
import { RQL_TABLES } from "../domain/catalog";
import type { RqlExecution, RqlExecutor } from "../ports/executor";
import { sqlQueryRunner } from "../query";
import {
  createRqlGate,
  createRqlPlaces,
  RQL_PARALLEL_QUERIES,
  RQL_PLACES_PER_PROJECT,
  RQL_POOL_PLACES,
  type RqlRunDeps,
  runRql,
} from "../run";
import { idle } from "./test-support";

/**
 * What one query can cost: its output columns, its cells, its bytes, the parse of its text and
 * the places it holds. Each test names the bound of `RQL_LIMITS` it shows. No test reads the
 * time of the machine: the clock of the file stands still unless a test moves it, the texts are
 * parsed in this process with no deadline, and a test waits for an event, never for a time.
 */

const NOW = new Date("2026-11-25T12:00:00.000Z");
const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const SCOPE = {
  content: "allowed" as const,
  since: new Date(NOW.getTime() - 3_600_000),
  until: NOW,
};

mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });

const compile = (text: string, parser = inProcessAstParser) =>
  compileRql(text, { now: NOW, content: "allowed" }, parser);

async function compiled(text: string): Promise<RqlCompiled> {
  const result = await compile(text);
  assert.ok(result.ok, JSON.stringify(result));
  return result;
}

async function refused(text: string, parser = inProcessAstParser) {
  const result = await compile(text, parser);
  assert.ok(!result.ok, `${text.slice(0, 80)} compiled`);
  return result.error;
}

/** The error of a text that is refused with no parse: the parser, the slow part, never sees it. */
async function refusedBeforeParse(text: string) {
  let parses = 0;
  const error = await refused(text, {
    parse: (query, project) => {
      parses += 1;
      return inProcessAstParser.parse(query, project);
    },
  });
  assert.equal(parses, 0, "the text reached the parser");
  return error;
}

function executor(answer: (run: RqlExecution) => Promise<unknown[][]>) {
  const runs: RqlExecution[] = [];
  const value: RqlExecutor = {
    execute: (run) => {
      runs.push(run);
      return answer(run);
    },
  };
  return { executor: value, runs };
}

const quiet = { observe: async () => {} };
/**
 * What a run of a test shares with no other test: its gate, its places of the pool, and no read of
 * the project for its organization. The places of the process (`rqlPlaces`) are left alone, so a
 * run that one test holds never takes a place from the next test.
 */
const alone = (): Pick<RqlRunDeps, "observe" | "gate" | "places" | "organizationOf"> => ({
  ...quiet,
  gate: createRqlGate(),
  places: createRqlPlaces(RQL_POOL_PLACES),
  organizationOf: async () => undefined,
});
/** Kind sql reads through the RQL executor: the metrics db is only the argument of the contract. */
const NO_DB = {} as never;

// Major 1: the memory of one result.

test("a select of more than maxSelectItems columns is refused at compile", async () => {
  const columns = (n: number) => Array.from({ length: n }, () => "trace_id").join(", ");
  assert.ok((await compile(`select ${columns(RQL_LIMITS.maxSelectItems)} from traces`)).ok);
  const error = await refused(`select ${columns(RQL_LIMITS.maxSelectItems + 1)} from traces`);
  assert.equal(error.code, "too_many_columns");
  assert.match(error.message, new RegExp(`at most ${RQL_LIMITS.maxSelectItems}`));
});

test("each column of an expanded * counts toward maxSelectItems", async () => {
  const events = RQL_TABLES.find(({ name }) => name === "events");
  assert.ok(events);
  const stars = Math.floor(RQL_LIMITS.maxSelectItems / events.columns.length) + 1;
  const error = await refused(
    `select ${Array.from({ length: stars }, () => "*").join(", ")} from events`,
  );
  assert.equal(error.code, "too_many_columns");
  assert.match(error.message, /each column of \* counts/);
});

test("a cell over maxCellChars is cut, and the result is marked truncated", async () => {
  const long = "x".repeat(RQL_LIMITS.maxCellChars + 500);
  const attributes = { key: "y".repeat(RQL_LIMITS.maxCellChars) };
  const { executor: fake } = executor(async () => [[long, attributes, "short"]]);
  const result = await runRql(
    await compiled("select name, attributes, model from events"),
    { projectId: A },
    { ...alone(), executor: fake },
  );
  assert.ok(result.ok);
  const [name, attrs, model] = result.rows[0] as [string, string, string];
  assert.equal(name, long.slice(0, RQL_LIMITS.maxCellChars));
  assert.equal(attrs, JSON.stringify(attributes).slice(0, RQL_LIMITS.maxCellChars));
  assert.equal(model, "short");
  assert.equal(result.truncated, true);
});

test("the rows stop before maxResultBytes, and the result is marked truncated", async () => {
  const cell = "z".repeat(RQL_LIMITS.maxCellChars);
  const { executor: fake, runs } = executor(async () =>
    Array.from({ length: RQL_LIMITS.maxLimit }, () => [cell]),
  );
  const result = await runRql(
    await compiled(`select name from events limit ${RQL_LIMITS.maxLimit}`),
    { projectId: A },
    { ...alone(), executor: fake },
  );
  assert.ok(result.ok);
  assert.equal(runs[0].maxBytes, RQL_LIMITS.maxResultBytes);
  assert.ok(Buffer.byteLength(JSON.stringify(result.rows)) <= RQL_LIMITS.maxResultBytes);
  assert.ok(result.rows.length > 0 && result.rows.length < RQL_LIMITS.maxLimit);
  assert.equal(result.truncated, true);
});

// Major 2: the parse of the text.

test("a text over maxTextChars is refused before the parse, and the contract has the same cap", async () => {
  assert.equal(MAX_SQL_TEXT, RQL_LIMITS.maxTextChars);
  const text = `select trace_id from traces where trace_id = '${"a".repeat(RQL_LIMITS.maxTextChars)}'`;
  const error = await refusedBeforeParse(text);
  assert.equal(error.code, "query_too_long");
  assert.match(error.message, new RegExp(`at most ${RQL_LIMITS.maxTextChars}`));
});

test("a run of statement separators is refused before the parse", async () => {
  const prefix = "select 1 from traces";
  const error = await refusedBeforeParse(
    prefix + ";".repeat(RQL_LIMITS.maxTextChars - prefix.length),
  );
  assert.equal(error.code, "multiple_statements");
  assert.equal(
    (await refused("select 1 from traces; select 2 from traces")).code,
    "multiple_statements",
  );
  // One closing separator is still one statement.
  assert.ok((await compile("select trace_id from traces; -- end")).ok);
});

test("a list of more than maxListItems items is refused before the parse", async () => {
  const prefix = "select trace_id from traces group by 1";
  const many = prefix + ",1".repeat((RQL_LIMITS.maxTextChars - prefix.length) / 2);
  const error = await refusedBeforeParse(many);
  assert.equal(error.code, "too_many_items");
  const items = (n: number) => Array.from({ length: n }, (_, i) => `'v${i}'`).join(",");
  assert.ok(
    (
      await compile(
        `select count(*) from traces where trace_id in (${items(RQL_LIMITS.maxListItems)})`,
      )
    ).ok,
  );
  assert.equal(
    (
      await refused(
        `select count(*) from traces where trace_id in (${items(RQL_LIMITS.maxListItems + 1)})`,
      )
    ).code,
    "too_many_items",
  );
  // A comma inside a text is not an item.
  assert.ok(
    (await compile(`select count(*) from traces where trace_id = '${",".repeat(500)}'`)).ok,
  );
});

test("a stored sql text over the cap gives a clear error at run, not a crash", async () => {
  const query: SqlQuery = {
    version: QUERY_VERSION,
    kind: "sql",
    text: `select trace_id from traces where trace_id = '${"a".repeat(RQL_LIMITS.maxTextChars)}'`,
    rqlVersion: RQL_VERSION,
  };
  await assert.rejects(
    runQuery(A, query, SCOPE, NO_DB),
    (error: unknown) =>
      error instanceof QueryError && /at most 4,000 characters/.test(error.message),
  );
});

// Major 3: the places.

/**
 * The ClickHouse of this server as a fake: `RQL_PARALLEL_QUERIES` runs at most for every project, a
 * run past them fails. A console or `run_rql` run of project A holds its
 * place until `release`; any other run (project B, an alert rule) answers at once.
 */
function poolOfEight() {
  let open = 0;
  let most = 0;
  const runs: RqlExecution[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const value: RqlExecutor = {
    async execute(run) {
      if (open >= RQL_PARALLEL_QUERIES) throw new Error("more runs than the places of RQL");
      open += 1;
      most = Math.max(most, open);
      runs.push(run);
      try {
        if (run.projectId === A && run.timeoutMs !== RQL_LIMITS.alertTimeoutMs) await held;
        return [["t"]];
      } finally {
        open -= 1;
      }
    },
  };
  return {
    executor: value,
    runs,
    release: () => release(),
    open: () => open,
    most: () => most,
  };
}

/**
 * Runs `body` while project A fills every place of its console and `run_rql` paths, and one more
 * query of each path waits in the queue of its gate. What is left of the pool is what B and the
 * alert rules get. The gates and the places are of this call alone. A's runs are released at the
 * end, also when `body` or the count fails, so no run outlasts its test.
 */
async function whileProjectAHoldsItsPlaces(
  body: (held: {
    pool: ReturnType<typeof poolOfEight>;
    read: (projectId: string, scope: QueryScope, text?: string) => Promise<SqlResult>;
    /** Releases A's runs: each of them, the two that waited too, gives its answer. */
    done: () => Promise<void>;
  }) => Promise<void>,
) {
  const pool = poolOfEight();
  const runner = sqlQueryRunner({
    run: {
      ...alone(),
      executor: pool.executor,
      gate: createRqlGate(RQL_LIMITS.parallelConsoleQueriesPerProject),
      // No cap of an organization here: the gates alone must stop A.
      places: createRqlPlaces({ ...RQL_POOL_PLACES, perOrganization: RQL_PARALLEL_QUERIES }),
    },
    agentGate: createRqlGate(RQL_LIMITS.parallelQueriesPerProject),
    alertGate: createRqlGate(RQL_LIMITS.parallelAlertQueriesPerProject),
    parser: inProcessAstParser,
  });
  const read = (projectId: string, scope: QueryScope, text = "select trace_id from traces") =>
    runner(
      projectId,
      { version: QUERY_VERSION, kind: "sql", text, rqlVersion: RQL_VERSION },
      { ...scope, content: "allowed" },
      NO_DB,
    );
  const agent = { ...SCOPE, purpose: "agent" as const };
  const runs = [
    ...Array.from({ length: RQL_LIMITS.parallelConsoleQueriesPerProject + 1 }, () =>
      read(A, SCOPE),
    ),
    ...Array.from({ length: RQL_LIMITS.parallelQueriesPerProject + 1 }, () => read(A, agent)),
  ];
  const own = RQL_LIMITS.parallelConsoleQueriesPerProject + RQL_LIMITS.parallelQueriesPerProject;
  try {
    // A's runs hold their places, and the one more query of each path is in its queue.
    await idle();
    assert.equal(pool.open(), own, "A holds 4 console and 2 run_rql places, no more");
    await body({
      pool,
      read,
      done: async () => {
        pool.release();
        await Promise.all(runs);
      },
    });
  } finally {
    pool.release();
    await Promise.allSettled(runs);
  }
}

test("no project can hold every RQL place: the places of its paths are fewer than the process has", () => {
  assert.equal(RQL_PARALLEL_QUERIES, 8);
  assert.equal(RQL_PLACES_PER_PROJECT, 7);
  assert.equal(
    RQL_PLACES_PER_PROJECT,
    RQL_LIMITS.parallelConsoleQueriesPerProject +
      RQL_LIMITS.parallelQueriesPerProject +
      RQL_LIMITS.parallelAlertQueriesPerProject,
  );
  assert.ok(RQL_PARALLEL_QUERIES > RQL_PLACES_PER_PROJECT, "the places outlast one project");
});

test("project B is answered while project A holds its 4 console and 2 run_rql places, of 8", async () => {
  await whileProjectAHoldsItsPlaces(async ({ pool, read, done }) => {
    const answer = await read(B, SCOPE);
    assert.equal(answer.kind, "sql");
    assert.deepEqual(answer.kind === "sql" && answer.rows, [["t"]]);
    const agentAnswer = await read(B, { ...SCOPE, purpose: "agent" });
    assert.equal(agentAnswer.kind, "sql");
    assert.equal(pool.runs.filter(({ projectId }) => projectId === B).length, 2);
    await done();
    assert.ok(pool.most() < RQL_PARALLEL_QUERIES, "the places never ran out");
  });
});

test("an alert rule of project A still evaluates while A holds its console and run_rql places", async () => {
  await whileProjectAHoldsItsPlaces(async ({ pool, read, done }) => {
    // A's rule and B's widget at the same time: they take the last two places.
    const [rule, other] = await Promise.all([
      read(A, { ...SCOPE, purpose: "alert" }, "select count(*) from traces"),
      read(B, SCOPE),
    ]);
    assert.equal(rule.kind, "sql");
    assert.equal(other.kind, "sql");
    assert.ok(
      pool.runs.some(
        ({ projectId, timeoutMs }) => projectId === A && timeoutMs === RQL_LIMITS.alertTimeoutMs,
      ),
      "the rule ran with the alert timeout",
    );
    assert.equal(pool.open(), 6, "A's console and run_rql places are still held");
    await done();
    assert.ok(pool.most() <= RQL_PARALLEL_QUERIES, "the places never ran out");
  });
});

test("describe_rql_schema gives the new bounds in its limits and its rules", () => {
  const { limits, rules } = describeRqlSchema();
  assert.equal(limits.maxTextChars, 4000);
  assert.equal(limits.maxSelectItems, 50);
  assert.equal(limits.maxCellChars, 2000);
  assert.equal(limits.maxResultBytes, 1_000_000);
  assert.equal(limits.parallelQueriesPerProject, 2);
  assert.equal(limits.parallelConsoleQueriesPerProject, 4);
  const text = rules.join("\n");
  for (const value of ["4000 characters", "50 output columns", "2000 characters", "1 MB"]) {
    assert.ok(text.includes(value), value);
  }
});

test("rows the executor stopped on its byte cap mark the result truncated, though they shrink once typed", async () => {
  // A text cell and 49 integers as ClickHouse gives a 64-bit integer (strings): typed, each integer loses its quotes.
  const row = ["t".repeat(1200), ...Array.from({ length: 49 }, () => "123456789012345")];
  const typedBytes = Buffer.byteLength(JSON.stringify([row[0], ...row.slice(1).map(Number)]));
  const rawBytes = Buffer.byteLength(JSON.stringify(row));
  // Enough rows to pass the cap as read, not as typed: what the executor gives when it stops.
  const count = Math.floor(RQL_LIMITS.maxResultBytes / typedBytes) - 1;
  assert.ok(count * rawBytes > RQL_LIMITS.maxResultBytes);
  const columns = ["name", ...Array.from({ length: 49 }, () => "input_tokens")].join(", ");
  const { executor: fake } = executor(async () => Array.from({ length: count }, () => [...row]));
  const result = await runRql(
    await compiled(`select ${columns} from events limit ${RQL_LIMITS.maxLimit}`),
    { projectId: A },
    { ...alone(), executor: fake },
  );
  assert.ok(result.ok);
  assert.equal(result.rows.length, count);
  assert.equal(result.truncated, true);
});
