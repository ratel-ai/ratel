import { seeded } from "./data";

/**
 * Harness data for the evals and sandbox tools: each function returns what the
 * tool puts in `data` (web/src/lib/mcp/operations/evals.ts, eval-datasets.ts,
 * sandboxes.ts). Deterministic: a seed gives the same rows every time.
 */

const NOW = Date.parse("2026-11-11T14:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const hex = (random: () => number, length: number) =>
  Array.from({ length }, () => Math.floor(random() * 16).toString(16)).join("");
const uuid = (random: () => number) =>
  `${hex(random, 8)}-${hex(random, 4)}-4${hex(random, 3)}-a${hex(random, 3)}-${hex(random, 12)}`;

const EVAL_NAMES = [
  "Refunds",
  "Order status",
  "Cancel a subscription",
  "Change the address",
  "Invoice copy",
  "Damaged item",
  "Late delivery",
  "Promo code",
  "Account locked",
  "Gift card balance",
];
const SCORER_NAMES = ["Answers the ask", "Calls lookup_order", "Under 5 s", "Polite", "No promise"];
const CASE_NAMES = [
  "Refund after 30 days",
  "Two orders, one late",
  "Wrong size, wants exchange",
  "Asks twice for the status",
  "Angry about the delay",
  "No order number",
  "Order from another account",
  "Refund to a closed card",
];
const LABELS = ["smoke", "edge", "regression", "from-trace"];
const SANDBOX_NAMES = ["support-agent", "billing-agent", "triage-agent", "search-agent"];

const evalName = (index: number) =>
  `${EVAL_NAMES[index % EVAL_NAMES.length]}${index >= EVAL_NAMES.length ? ` ${Math.floor(index / EVAL_NAMES.length) + 1}` : ""}`;
const caseName = (index: number) =>
  `${CASE_NAMES[index % CASE_NAMES.length]}${index >= CASE_NAMES.length ? ` (${Math.floor(index / CASE_NAMES.length) + 1})` : ""}`;

/** evals_list's rows. */
export function evals(count: number, seed = 51) {
  const random = seeded(seed);
  return Array.from({ length: count }, (_, index) => ({
    evalId: uuid(random),
    name: evalName(index),
    taskId: `task-${index % 4}`,
    version: 1 + Math.floor(random() * 5),
    sandboxName: SANDBOX_NAMES[index % SANDBOX_NAMES.length] as string,
    trials: 1 + Math.floor(random() * 3),
    scorers: SCORER_NAMES.slice(0, 1 + Math.floor(random() * SCORER_NAMES.length)),
    cases: Math.floor(random() * 40),
  }));
}

/** evals_get's data: the newest version, its scorers and the cases of its dataset. */
export function evalDetail(row: ReturnType<typeof evals>[number], caseCount = 6) {
  const random = seeded(row.name.length + caseCount);
  return {
    evalId: row.evalId,
    name: row.name,
    taskId: row.taskId,
    version: row.version,
    sandboxName: row.sandboxName,
    params: { model: "claude-sonnet-5-5", temperature: 0 },
    trials: row.trials,
    scorers: row.scorers.map((name, index) =>
      index % 2 === 0
        ? {
            name,
            gating: true,
            kind: "check",
            check: { path: "duration_ms", op: "lte", value: 5000 },
          }
        : {
            name,
            gating: index !== 3,
            kind: "judge",
            question: `Does the answer do this: ${name.toLowerCase()}?`,
          },
    ),
    cases: Array.from({ length: caseCount }, (_, index) => ({
      caseId: uuid(random),
      name: caseName(index),
      labels: [LABELS[index % LABELS.length] as string],
      version: 1 + (index % 3),
    })),
  };
}

/** evals_list_datasets' rows (lib/views/evals/history-view.ts datasetsView). */
export function datasets(count: number, seed = 53) {
  const random = seeded(seed);
  const someEvals = evals(Math.max(count, 3), seed + 1);
  return Array.from({ length: count }, (_, index) => {
    const fixed = index % 3 !== 2;
    return {
      datasetId: uuid(random),
      name: `${evalName(index)} cases`,
      kind: fixed ? "fixed" : "last_traces",
      rows: fixed ? Math.floor(random() * 60) : null,
      query: fixed ? null : "The last 50 traces",
      updatedAt: ago(30 + index * 410),
      evals: index % 4 === 3 ? [] : [{ evalId: someEvals[index]?.evalId, name: evalName(index) }],
    };
  });
}

/** evals_get_dataset's data: the dataset and its rows. */
export function datasetDetail(row: ReturnType<typeof datasets>[number], rowCount = 6) {
  const random = seeded(row.name.length + rowCount);
  return {
    datasetId: row.datasetId,
    name: row.name,
    description: rowCount > 0 ? "Asks that the support agent got wrong last month." : null,
    query: row.kind === "fixed" ? { kind: "fixed" } : { kind: row.kind, limit: 50 },
    rows: Array.from({ length: rowCount }, (_, index) => {
      const fromTrace = index % 3 !== 1;
      return {
        rowId: uuid(random),
        name: caseName(index),
        labels: [LABELS[index % LABELS.length] as string],
        kind: fromTrace ? "trace" : "values",
        turnId: fromTrace ? `turn-${hex(random, 10)}` : null,
        version: 1 + (index % 2),
        input: `{"message":"${caseName(index)}, can you help?"}`,
      };
    }),
  };
}

/** evals_list_cases' rows. */
export function evalCases(count: number, seed = 57) {
  const random = seeded(seed);
  const owners = evals(3, seed + 1);
  return Array.from({ length: count }, (_, index) => ({
    caseId: uuid(random),
    evalId: owners[index % owners.length]?.evalId as string,
    name: caseName(index),
    labels: index % 5 === 4 ? [] : [LABELS[index % LABELS.length] as string],
    version: 1 + Math.floor(random() * 4),
    createdAt: ago(60 + index * 300),
  }));
}

/** evals_get_case's data: the version that counts in a run. */
export function caseDetail(row: ReturnType<typeof evalCases>[number], withVersion = true) {
  const random = seeded(row.name.length);
  return {
    caseId: row.caseId,
    evalId: row.evalId,
    name: row.name,
    labels: row.labels,
    version: withVersion
      ? {
          versionId: uuid(random),
          number: row.version,
          input: { message: `${row.name}: where is my money?` },
          expectedOutput: "The agent looks up the order, then says when the refund arrives.",
          sourceOutput: "Your refund is on its way.",
          earlierTurns: 2,
          toolFixtures: 1,
          createdAt: ago(45),
        }
      : null,
  };
}

/** evals_list_scorers' rows (lib/views/evals/scorer-library.ts LibraryEntry). */
export function libraryScorers(count: number, seed = 59) {
  const random = seeded(seed);
  const sources = ["project", "predefined", "eval"] as const;
  return Array.from({ length: count }, (_, index) => {
    const source = sources[index % sources.length] as (typeof sources)[number];
    const usable = random() > 0.2;
    const id = source === "predefined" ? `predefined-${index}` : uuid(random);
    return {
      source,
      id: source === "eval" ? `${uuid(random)}:${id}` : id,
      name: `${SCORER_NAMES[index % SCORER_NAMES.length]}${index >= SCORER_NAMES.length ? ` ${index}` : ""}`,
      description: source === "predefined" ? "A ready-made check of the answer." : null,
      kind: index % 2 === 0 ? "check" : "judge",
      usable,
      why: usable ? null : "It reads a trace attribute that a trial does not have.",
      settings:
        source === "predefined"
          ? [{ name: "limit", type: "number", description: "The most it may be." }]
          : [],
      evalName: source === "eval" ? evalName(index) : null,
    };
  });
}

/** evals_list_runs' rows, newest first. */
export function evalRuns(count: number, seed = 61) {
  const random = seeded(seed);
  const owners = evals(3, seed + 1);
  return Array.from({ length: count }, (_, index) => {
    const running = index === 0 && seed % 2 === 1;
    const total = 6 + Math.floor(random() * 30);
    const fail = Math.floor(random() * total * 0.3);
    const invalid = random() < 0.3 ? 1 : 0;
    const open = running ? Math.floor(total / 3) : 0;
    return {
      runId: uuid(random),
      evalId: owners[index % owners.length]?.evalId ?? null,
      state: running ? "running" : "completed",
      sandboxVersionId: uuid(random),
      sandboxName: SANDBOX_NAMES[index % 2] as string,
      counts: { pass: total - fail - invalid - open, fail, invalid, open },
      baseline: index === 3,
      createdAt: ago(20 + index * 180),
    };
  });
}

/** evals_get_trial's data: one trial in full. */
export function trialDetail(seed = 63, scorerCount = 3) {
  const random = seeded(seed);
  const failed = seed % 2 === 0;
  return {
    trialId: uuid(random),
    runId: uuid(random),
    caseId: uuid(random),
    caseName: caseName(seed),
    index: seed % 3,
    state: "done",
    result: failed ? "fail" : "pass",
    reason: failed ? "A gating scorer failed: Calls lookup_order." : null,
    output: "Your order 4512 left the warehouse on Monday. It arrives on Thursday.",
    toolCalls: Array.from({ length: scorerCount }, (_, index) => ({
      name: index === 0 ? "lookup_order" : "track_shipment",
      arguments: { orderId: "4512" },
      result: { status: "shipped" },
    })),
    scorers: Array.from({ length: scorerCount }, (_, index) => ({
      name: SCORER_NAMES[index % SCORER_NAMES.length] as string,
      kind: index % 2 === 0 ? "check" : "judge",
      gating: index !== 2,
      status: failed && index === 1 ? "fail" : "pass",
      reason: index % 2 === 0 ? "duration_ms 3120 ≤ 5000" : "The answer names the day it arrives.",
      ...(index % 2 === 1 ? { model: "claude-haiku-5-5" } : {}),
    })),
    durationMs: Math.round(1_500 + random() * 6_000),
    costUsd: Math.round(random() * 4_000) / 100_000,
    sandboxRunId: uuid(random),
    traceId: hex(random, 32),
  };
}

const VERSION_STATUSES = ["ready", "ready", "failed", "preparing", "retired"] as const;
const VERSION_ORIGINS = [
  { branch: "fix/refund-once", pullRequest: 123, pullRequestTitle: "Never refund an order twice" },
  { branch: "main", pullRequest: null, pullRequestTitle: null },
  null,
];

/** The label that operations/sandboxes.ts gives (`version-label.ts`), for the harness rows. */
function labelOf(
  versionId: string,
  commit: string | null,
  origin: (typeof VERSION_ORIGINS)[number],
): string {
  const short = commit?.slice(0, 7) ?? null;
  const name = origin?.pullRequestTitle
    ? `#${origin.pullRequest} ${origin.pullRequestTitle}`
    : (origin?.branch ?? null);
  if (name) return short ? `${name} (${short})` : name;
  return short ?? versionId.slice(0, 8);
}

/** sandbox_list's rows: one per sandbox name, with its newest versions. */
export function sandboxes(count: number, seed = 67) {
  const random = seeded(seed);
  return Array.from({ length: count }, (_, index) => {
    const versionCount = 1 + Math.floor(random() * 8);
    const versions = Array.from({ length: Math.min(versionCount, 5) }, (_, at) => {
      const versionId = uuid(random);
      const commit = random() < 0.85 ? hex(random, 12) : null;
      const origin = VERSION_ORIGINS[(index + at) % VERSION_ORIGINS.length] ?? null;
      return {
        versionId,
        status: VERSION_STATUSES[(index + at) % VERSION_STATUSES.length] as string,
        commit,
        label: labelOf(versionId, commit, origin),
        origin,
        createdAt: ago(15 + index * 600 + at * 1_440),
      };
    });
    return {
      name: `${SANDBOX_NAMES[index % SANDBOX_NAMES.length]}${index >= SANDBOX_NAMES.length ? `-${index}` : ""}`,
      newestReadyVersionId: versions.find(({ status }) => status === "ready")?.versionId ?? null,
      versionId:
        (versions.find(({ status }) => status === "ready") ?? versions[0])?.versionId ?? null,
      versionCount,
      versions,
    };
  });
}

/** sandbox_get_version's data, with the sources of its secrets. */
export function sandboxVersion(name: string, versionId: string, full = true, reason?: string) {
  return {
    versionId,
    name,
    status: reason ? "failed" : "ready",
    ...(reason ? { reason } : {}),
    input: {
      example: { message: "Where is my order 4512?" },
      ...(full ? { schema: { type: "object", required: ["message"] } } : {}),
    },
    params: full
      ? [
          {
            name: "model",
            type: "enum",
            options: ["claude-sonnet-5-5", "claude-haiku-5-5"],
            default: "claude-sonnet-5-5",
          },
          { name: "temperature", type: "number", default: 0 },
          { name: "strict", type: "boolean", default: true, description: "Refuse off-topic asks." },
        ]
      : [],
    tools: full
      ? [
          { name: "lookup_order", mode: "simulated" },
          { name: "track_shipment", mode: "live" },
          { name: "issue_refund", mode: "simulated" },
        ]
      : [],
    timeoutSeconds: full ? 120 : null,
    smoke: full
      ? {
          ok: true,
          output: "Your order 4512 left the warehouse on Monday.",
          durationMs: 4_210,
          logs: { text: "agent ready on :8080\nPOST /run 200", truncated: false },
        }
      : null,
    git: full ? { commit: "9f2c1e7a4b3d5e6f", dirty: false } : null,
    label: full ? "#123 Never refund an order twice (9f2c1e7)" : versionId.slice(0, 8),
    origin: full
      ? {
          branch: "fix/refund-once",
          pullRequest: 123,
          pullRequestTitle: "Never refund an order twice",
        }
      : null,
    createdAt: ago(240),
    secrets: full
      ? [
          { name: "ANTHROPIC_API_KEY", source: "project" },
          { name: "ORDERS_TOKEN", source: "sandbox" },
          { name: "SLACK_WEBHOOK", source: "missing" },
        ]
      : [],
  };
}

/** sandbox_get_run's data (operations/sandboxes.ts runResult). */
export function sandboxRun(seed = 71, toolCallCount = 2, failed = false) {
  const random = seeded(seed);
  return {
    runId: uuid(random),
    status: failed ? "failed" : "completed",
    input: { message: "Where is my order 4512?" },
    output: failed ? null : "Your order 4512 left the warehouse on Monday. It arrives on Thursday.",
    ...(failed
      ? { error: { code: "timeout", message: "The agent did not answer in 120 s." } }
      : {}),
    params: { model: "claude-sonnet-5-5" },
    toolCalls: Array.from({ length: toolCallCount }, (_, index) => ({
      name: index % 2 === 0 ? "lookup_order" : "track_shipment",
      source: index % 2 === 0 ? "simulated" : "live",
      arguments: { orderId: "4512" },
    })),
    logs: { text: failed ? "POST /run\nno answer after 120 s" : "POST /run 200", truncated: false },
    versionId: uuid(random),
    durationMs: failed ? 120_000 : Math.round(2_000 + random() * 8_000),
    traceId: failed ? null : hex(random, 32),
    createdAt: ago(12),
    finishedAt: ago(10),
  };
}

type RunOptions = {
  cases?: number;
  /** The params of each variant of a matrix; none for a run with no matrix. */
  variants?: Array<Record<string, unknown>>;
  scorers?: string[];
  trialsPerCase?: number;
  running?: boolean;
  /** Without content access: no input, no output. */
  withheld?: boolean;
  /** The pinned baseline of the eval: this run itself, another run, or none. */
  baseline?: "self" | "other" | null;
};

/** evals_get_run's data (operations/evals.ts runView, suiteView and runFields). */
export function evalRun(seed = 81, options: RunOptions = {}) {
  const {
    cases = 6,
    variants = [],
    scorers = SCORER_NAMES.slice(0, 3),
    trialsPerCase = 2,
    running = false,
    withheld = false,
    baseline = "other",
  } = options;
  const random = seeded(seed);
  const runId = uuid(random);
  const evalId = uuid(random);
  // As evals_get_run: the baseline itself has no baseline run, and says it is the baseline.
  const baselineRunId = baseline === "other" ? uuid(random) : null;
  const variantCount = Math.max(variants.length, 1);
  const rows = Array.from({ length: cases }, (_, at) => {
    const hard = random();
    const trials = Array.from({ length: variantCount * trialsPerCase }, (_, slot) => {
      const variant = Math.floor(slot / trialsPerCase);
      const open = running && random() < 0.35;
      // Harder cases fail more; a later variant (a stronger model) fails less.
      const failChance = Math.max(0.02, hard * 0.45 - variant * 0.1);
      const roll = random();
      const result = open
        ? null
        : roll < failChance
          ? "fail"
          : roll < failChance + 0.03
            ? "invalid"
            : "pass";
      const crashed = result === "fail" && random() < 0.15;
      return {
        trialId: uuid(random),
        index: slot % trialsPerCase,
        variant,
        state: open ? "running" : "done",
        result,
        output:
          open || withheld || result === "invalid"
            ? null
            : result === "fail"
              ? "I cannot find that order."
              : `Order ${4500 + at} left the warehouse on Monday. It arrives on Thursday.`,
        ...(result === "invalid" ? { reason: "The sandbox run timed out after 120 s." } : {}),
        scorers:
          open || crashed || result === "invalid"
            ? []
            : scorers.map((name, index) => ({
                name,
                gating: index !== scorers.length - 1 || scorers.length === 1,
                status:
                  result === "fail" && index === at % Math.max(scorers.length - 1, 1)
                    ? "fail"
                    : "pass",
              })),
      };
    });
    return {
      caseId: uuid(random),
      name: caseName(at),
      version: 1 + (at % 3),
      input: withheld ? null : { message: `${caseName(at)}: where is order ${4500 + at}?` },
      expectedOutput: withheld
        ? null
        : at % 4 === 3
          ? null
          : "Looks up the order, then says the day it arrives.",
      counts: countOf(trials),
      trials,
    };
  });
  const all = rows.flatMap(({ trials }) => trials);
  // A trial whose agent failed (no scorer result) is a fail of every scorer.
  const statuses = (trials: typeof all, name: string) =>
    trials.flatMap(({ result, scorers: list }) =>
      result === "fail" && list.length === 0
        ? ["fail"]
        : list.filter((one) => one.name === name).map(({ status }) => status),
    );
  const scorerScores = scorers.map((name, index) => {
    const results = statuses(all, name);
    const pass = results.filter((status) => status === "pass").length;
    return {
      scorerId: `s${index + 1}`,
      name,
      gating: index !== scorers.length - 1 || scorers.length === 1,
      pass,
      fail: results.length - pass,
      notScored: 0,
      passRate: results.length > 0 ? pass / results.length : null,
    };
  });
  const rates = scorerScores.flatMap(({ passRate }) => (passRate === null ? [] : [passRate]));
  const score = rates.length > 0 ? rates.reduce((sum, rate) => sum + rate, 0) / rates.length : null;
  const variantScore = (index: number) => {
    const trials = all.filter(({ variant }) => variant === index);
    const rated = scorers.flatMap((name) => {
      const results = statuses(trials, name);
      return results.length > 0
        ? [results.filter((one) => one === "pass").length / results.length]
        : [];
    });
    return {
      score: rated.length > 0 ? rated.reduce((sum, rate) => sum + rate, 0) / rated.length : null,
      counts: countOf(trials),
    };
  };
  const delta =
    baseline === "other" && score !== null ? Math.round((random() - 0.5) * 30) / 100 : null;
  return {
    runId,
    state: running ? "running" : "completed",
    counts: countOf(all),
    cases: rows,
    sandboxVersionId: uuid(random),
    sandboxName: "support-agent",
    params: { model: "claude-sonnet-5-5" },
    trialsPerCase,
    createdAt: ago(25),
    finishedAt: running ? null : ago(18),
    ...(withheld ? { contentWithheld: true } : {}),
    baselineRunId,
    isBaseline: baseline === "self",
    verdict: baseline === "other" ? (delta !== null && delta < 0 ? "regressed" : "improved") : null,
    evals: [
      {
        evalId,
        key: evalId,
        name: "Order status",
        version: 3,
        cases,
        counts: countOf(all),
        score,
        scorers: scorerScores,
        delta: delta === null ? null : { score: delta, scorers: [] },
        deltaRefusal: null,
      },
    ],
    evalId,
    datasetId: uuid(random),
    variants: variants.map((params, index) => ({ index, params })),
    run: {
      score,
      rule: "The score of a run is the mean of its scorer pass rates over all the valid trials of the run.",
      variants:
        variants.length > 0
          ? variants.map((params, index) => ({ index, params, ...variantScore(index) }))
          : [{ index: null, params: {}, ...variantScore(0) }],
    },
    runDelta: delta === null ? null : { score: delta },
    runDeltaRefusal:
      baseline === null
        ? { reason: "no_baseline", message: "The eval has no pinned baseline." }
        : null,
  };
}

function countOf(trials: ReadonlyArray<{ result: string | null }>) {
  const counts = { pass: 0, fail: 0, invalid: 0, open: 0 };
  for (const { result } of trials) counts[(result ?? "open") as keyof typeof counts] += 1;
  return counts;
}

const CHANGES = ["unchanged", "unchanged", "unchanged", "regressed", "improved", "unchanged"];
const RULE =
  "A case that went from pass to fail in this run is a regression. With none, a case that went from fail to pass is an improvement.";

/** evals_compare's data (operations/evals.ts comparisonView), with the scorer totals. */
export function evalComparison(
  seed = 93,
  options: { cases?: number; withheld?: boolean; pinned?: boolean; quiet?: boolean } = {},
) {
  const { cases = 10, withheld = false, pinned = true, quiet = false } = options;
  const random = seeded(seed);
  const side = (status: "pass" | "fail" | "invalid", at: number) => ({
    status,
    counts: {
      pass: status === "pass" ? 2 : status === "fail" ? 1 : 0,
      fail: status === "fail" ? 1 : 0,
      invalid: status === "invalid" ? 2 : 0,
      open: 0,
    },
    output: withheld
      ? null
      : status === "pass"
        ? `Order ${4500 + at} left the warehouse on Monday. It arrives on Thursday.`
        : status === "fail"
          ? "I cannot find that order."
          : null,
  });
  const rows = Array.from({ length: cases }, (_, at) => {
    const change = quiet
      ? "unchanged"
      : at === cases - 1 && cases > 6
        ? "added"
        : at === cases - 2 && cases > 8
          ? "excluded"
          : (CHANGES[Math.floor(random() * CHANGES.length)] as string);
    const before = change === "regressed" ? "pass" : change === "improved" ? "fail" : "pass";
    const after = change === "regressed" ? "fail" : change === "improved" ? "pass" : before;
    return {
      caseId: uuid(random),
      name: caseName(at),
      change,
      baseline: change === "added" ? null : side(before, at),
      candidate: change === "removed" ? null : side(after, at),
    };
  });
  const regressed = rows.some(({ change }) => change === "regressed");
  const improved = rows.some(({ change }) => change === "improved");
  const scorer = (name: string, index: number) => {
    const total = cases * 2;
    const beforePass = Math.round(total * (0.7 + random() * 0.25));
    const afterPass = Math.min(total, Math.max(0, beforePass + Math.round((random() - 0.45) * 6)));
    return {
      evalName: "Order status",
      name,
      gating: index < 2,
      baseline: {
        pass: beforePass,
        fail: total - beforePass,
        notScored: 0,
        passRate: beforePass / total,
      },
      candidate: {
        pass: afterPass,
        fail: total - afterPass,
        notScored: 0,
        passRate: afterPass / total,
      },
      delta: (afterPass - beforePass) / total,
    };
  };
  return {
    verdict: regressed ? "regressed" : improved ? "improved" : "unchanged",
    rule: RULE,
    baselineRunId: uuid(random),
    baselinePinned: pinned,
    candidateRunId: uuid(random),
    changedCases: rows.filter(({ change }) => change !== "unchanged"),
    excludedMessage: rows.some(({ change }) => change === "excluded")
      ? "One case is left out: the scorers of its eval differ between the two runs."
      : null,
    scorers: SCORER_NAMES.slice(0, 3).map(scorer),
    unchangedCases: rows
      .filter(({ change }) => change === "unchanged")
      .map(({ caseId, name, candidate }) => ({ caseId, name, status: candidate?.status ?? null })),
    ...(withheld ? { contentWithheld: true } : {}),
  };
}

/** evals_get_history's data (lib/views/evals/history-view.ts evalHistory): the newest run first. */
export function evalHistory(
  count: number,
  options: { seed?: number; baselineAt?: number | null; running?: boolean } = {},
) {
  const { seed = 101, baselineAt = 3, running = false } = options;
  const random = seeded(seed);
  const evalId = uuid(random);
  // Oldest first while it is made: the score climbs, with noise.
  const oldestFirst = Array.from({ length: count }, (_, at) => {
    const score = Math.min(
      1,
      Math.max(0, 0.55 + (at / Math.max(count, 1)) * 0.35 + (random() - 0.5) * 0.16),
    );
    return {
      experimentId: uuid(random),
      at: new Date(NOW - (count - at) * 26 * 3_600_000).toISOString(),
      state: "completed" as "running" | "completed",
      datasetId: uuid(random),
      sandboxVersionId: uuid(random),
      sandboxName: "support-agent",
      scorers: SCORER_NAMES.slice(0, 3),
      params: { model: "claude-sonnet-5-5" },
      variants: [],
      score: (Math.round(score * 1000) / 1000) as number | null,
    };
  });
  const newestFirst = oldestFirst.reverse();
  if (running && newestFirst[0]) {
    newestFirst[0].state = "running";
    newestFirst[0].score = null;
  }
  const baselineId = baselineAt === null ? null : (newestFirst[baselineAt]?.experimentId ?? null);
  const baselineScore = newestFirst.find(({ experimentId }) => experimentId === baselineId)?.score;
  return {
    evalId,
    name: "Order status",
    datasetId: uuid(random),
    baselineId,
    rule: "The score of a run is the mean of its scorer pass rates over all the valid trials of the run.",
    runs: newestFirst.map((run) => {
      const isBaseline = run.experimentId === baselineId;
      const delta =
        baselineScore == null || isBaseline || run.score === null
          ? null
          : { score: Math.round((run.score - baselineScore) * 1000) / 1000 };
      return {
        ...run,
        delta,
        deltaRefusal:
          baselineId === null
            ? { reason: "no_baseline", message: "The eval has no pinned baseline." }
            : null,
        isBaseline,
      };
    }),
    scorerSeries: SCORER_NAMES.slice(0, 3).map((name, index) => ({
      scorerId: `s${index + 1}`,
      name,
      gating: index < 2,
      points: [...newestFirst].reverse().map(({ experimentId, at, score }) => ({
        experimentId,
        at,
        passRate:
          score === null
            ? null
            : Math.min(1, Math.round((score + (index - 1) * 0.05) * 1000) / 1000),
      })),
    })),
  };
}
