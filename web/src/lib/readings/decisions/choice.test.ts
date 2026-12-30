import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import { setModelCallSink } from "@/lib/platform/model-call";
import { choiceClient } from "./choice";
import { resolveDecisionEngine, usdPerInputToken } from "./engine";
import type { CorpusEntry, JudgeCase } from "./judge";
import { DecisionCallError, OPENAI_DECISIONS_MODEL, OPENAI_USD_PER_INPUT_TOKEN } from "./openai";
import { judgeEngineOver } from "./openai-judge";
import { judgeFromConfig } from "./resolve";

/** The settings `env` resolves to (`web/src/config.ts`). */
const cfg = (env: Record<string, string | undefined> = {}) => resolveConfig({ env });

/**
 * The decision vendors of the System One family (ADR-0018 §9), from the environment variables to
 * the request on the wire.
 */

interface Seen {
  url: string;
  auth: string | null;
  googleKey: string | null;
  body: {
    model: string;
    state?: string;
    input?: string;
    questions: Record<
      string,
      { type: string; instructions: string; criteria: Record<string, string> }
    >;
  };
}

function server(...responses: Array<Response | Error>) {
  const seen: Seen[] = [];
  const queue = [...responses];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    seen.push({
      url: String(url),
      auth: new Headers(init?.headers).get("authorization"),
      googleKey: new Headers(init?.headers).get("x-goog-api-key"),
      body: JSON.parse(String(init?.body)),
    });
    const next = queue.shift();
    if (!next) throw new Error("the fake server has no answer left");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { seen, fetchImpl };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

/** The answer a System One server gives to the one `tool` question. */
function answer(probabilities: Record<string, number>, extra: Record<string, unknown> = {}) {
  return json({
    model: "decider-1",
    answers: { tool: { type: "choice", probabilities, ...extra } },
    usage: { input_tokens: 321 },
  });
}

const noSleep = async () => {};
const OPTIONS = [
  { id: "refund", does: "Refund a charge", searchable: "Return money | Use cases: refunds" },
  { id: "list", does: "List charges" },
  { id: "create", does: "Create a charge" },
];
const FRAMING = { about: "A user searched a tool catalog.", question: "Which tool fits?" };

function client(fetchImpl: typeof fetch, extra: Record<string, unknown> = {}) {
  return choiceClient({
    vendor: "custom",
    baseUrl: "https://decide.test/",
    model: "decider-1",
    apiKey: "key-1",
    fetchImpl,
    sleep: noSleep,
    ...extra,
  });
}

test("one question: the request, and the answer mapped back to the options' ids", async () => {
  const { seen, fetchImpl } = server(answer({ t0: 0.84, t1: 0.15, t2: 0.01 }));
  const result = await client(fetchImpl).decideChoice("I was charged twice", OPTIONS, FRAMING);

  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "https://decide.test/v1/systemone");
  assert.equal(seen[0].auth, "Bearer key-1");
  assert.deepEqual(seen[0].body, {
    model: "decider-1",
    state: "A user searched a tool catalog.\n\nSearch query: I was charged twice",
    questions: {
      tool: {
        type: "choice",
        instructions: "Which tool fits?",
        // Index keys, not ids: an id may be long or odd, and the key is part of what is read.
        criteria: {
          t0: "What it does: Refund a charge\nWhen to use: Return money",
          t1: "What it does: List charges",
          t2: "What it does: Create a charge",
        },
      },
    },
  });
  assert.deepEqual(result, {
    answer: {
      choice: "refund",
      confidence: 0.84,
      probabilities: { refund: 0.84, list: 0.15, create: 0.01 },
    },
    inputTokens: 321,
  });
});

test("a question in the caller's own words goes as it is, with no search query in it", async () => {
  const { seen, fetchImpl } = server(answer({ t0: 0.1, t1: 0.8, t2: 0.1 }));
  const asked = await client(fetchImpl).ask({
    input: "Output of the run: done.",
    instructions: "Judge the run.",
    options: OPTIONS,
  });
  assert.equal(seen[0].body.state, "Output of the run: done.");
  assert.equal(seen[0].body.questions.tool.instructions, "Judge the run.");
  assert.equal(asked.answer?.choice, "list");
  assert.equal(asked.inputTokens, 321);
});

test("a server that redirects is not followed: the question and the key stay at the address set", async () => {
  const { fetchImpl } = server(answer({ t0: 0.9, t1: 0.1 }));
  let redirect: unknown;
  const watched = ((url: string, init: RequestInit) => {
    redirect = init.redirect;
    return fetchImpl(url, init);
  }) as unknown as typeof fetch;
  await client(watched).decideChoice("q", OPTIONS.slice(0, 2), FRAMING);
  assert.equal(redirect, "error");
});

test("a server's own choice and confidence are used when it gives them", async () => {
  const { fetchImpl } = server(answer({ t0: 0.5, t1: 0.5 }, { choice: "t1", confidence: 0.61 }));
  const result = await client(fetchImpl).decideChoice("q", OPTIONS.slice(0, 2), FRAMING);
  assert.equal(result.answer?.choice, "list");
  assert.equal(result.answer?.confidence, 0.61);
});

test("a server without a key gets no authorization header", async () => {
  const { seen, fetchImpl } = server(answer({ t0: 0.9, t1: 0.1 }));
  await client(fetchImpl, { apiKey: undefined }).decideChoice("q", OPTIONS.slice(0, 2), FRAMING);
  assert.equal(seen[0].auth, null);
});

test("usage a server does not report is estimated, so a budget still moves", async () => {
  const { fetchImpl } = server(
    json({ answers: { tool: { type: "choice", probabilities: { t0: 0.9, t1: 0.1 } } } }),
  );
  const result = await client(fetchImpl).decideChoice("q", OPTIONS.slice(0, 2), FRAMING);
  assert.ok(result.inputTokens > 20);
});

test("one option is the answer, and nothing is asked", async () => {
  const { seen, fetchImpl } = server();
  const result = await client(fetchImpl).decideChoice("q", OPTIONS.slice(0, 1), FRAMING);
  assert.deepEqual(result, {
    answer: { choice: "refund", confidence: 1, probabilities: { refund: 1 } },
    inputTokens: 0,
  });
  assert.equal(seen.length, 0);
});

test("what it can be relied on for: no refusals", () => {
  const { capabilities, model } = client(server().fetchImpl);
  assert.equal(model, "decider-1");
  assert.deepEqual(capabilities, { refusals: false });
});

test("failures carry the same reasons as the OpenAI engine's", async () => {
  const rejected = server(json({ error: "bad key" }, 401));
  await assert.rejects(
    client(rejected.fetchImpl).decideChoice("q", OPTIONS, FRAMING),
    (error: unknown) => error instanceof DecisionCallError && error.reason === "credentials",
  );
  assert.equal(rejected.seen.length, 1);

  const busy = server(json({}, 503), json({}, 503), answer({ t0: 1, t1: 0, t2: 0 }));
  assert.equal(
    (await client(busy.fetchImpl).decideChoice("q", OPTIONS, FRAMING)).answer?.choice,
    "refund",
  );
  assert.equal(busy.seen.length, 3);

  const limited = server(json({}, 429));
  await assert.rejects(
    client(limited.fetchImpl).decideChoice("q", OPTIONS, FRAMING),
    (error: unknown) => error instanceof DecisionCallError && error.reason === "rate_limited",
  );

  const waited = server(json({}, 429), answer({ t0: 1, t1: 0, t2: 0 }));
  await client(waited.fetchImpl, { retryRateLimit: true }).decideChoice("q", OPTIONS, FRAMING);
  assert.equal(waited.seen.length, 2);

  // A plan's usage running out is the server being unavailable to us, not a bad key.
  const spent = server(json({}, 402));
  await assert.rejects(
    client(spent.fetchImpl).decideChoice("q", OPTIONS, FRAMING),
    (error: unknown) => error instanceof DecisionCallError && error.reason === "unavailable",
  );
  assert.equal(spent.seen.length, 1);

  const garbled = server(json({ answers: {} }), json({ answers: {} }), json({ answers: {} }));
  await assert.rejects(
    client(garbled.fetchImpl).decideChoice("q", OPTIONS, FRAMING),
    (error: unknown) => error instanceof DecisionCallError && error.reason === "unreadable",
  );
});

test("each question is one spend line", async () => {
  const lines: Record<string, unknown>[] = [];
  const restore = setModelCallSink({
    info: (fields) => void lines.push(fields),
    warn: (fields) => void lines.push(fields),
  });
  try {
    const { fetchImpl } = server(answer({ t0: 0.9, t1: 0.1 }));
    await client(fetchImpl, { feature: "match_quality_judge" }).decideChoice(
      "q",
      OPTIONS.slice(0, 2),
      FRAMING,
    );
  } finally {
    restore();
  }
  assert.equal(lines.length, 1);
  assert.equal(lines[0].provider, "custom");
  assert.equal(lines[0].model, "decider-1");
  assert.equal(lines[0].feature, "match_quality_judge");
  assert.equal(lines[0].input_tokens, 321);
  assert.equal(lines[0].outcome, "ok");
});

/* - Google's own way -------------------------------------------------------- */

test("google: its address, its header, its field names", async () => {
  const { seen, fetchImpl } = server(
    json({
      answers: {
        tool: {
          type: "choice",
          choice: "t1",
          confidence: 0.9,
          probabilities: { t0: 0.1, t1: 0.9 },
        },
      },
      usage: { total_input_tokens: 77 },
    }),
  );
  const google = choiceClient({
    vendor: "google",
    baseUrl: "https://generativelanguage.googleapis.com",
    model: "gemini-decision-1",
    apiKey: "gemini-key",
    fetchImpl,
    sleep: noSleep,
  });
  const result = await google.decideChoice("q", OPTIONS.slice(0, 2), FRAMING);
  assert.equal(seen[0].url, "https://generativelanguage.googleapis.com/v1beta/decisions");
  assert.equal(seen[0].auth, null);
  assert.equal(seen[0].googleKey, "gemini-key");
  assert.equal(seen[0].body.input, "A user searched a tool catalog.\n\nSearch query: q");
  assert.equal(seen[0].body.state, undefined);
  assert.equal(result.answer?.choice, "list");
  assert.equal(result.inputTokens, 77);
  assert.equal(google.capabilities.refusals, true);
});

test("google: an input it blocks is a question not answered, not a failure", async () => {
  const blocked = server(json({ error: { code: "safety", message: "blocked" } }, 400));
  const ask = (fetchImpl: typeof fetch, vendor: "google" | "levanto") =>
    choiceClient({
      vendor,
      baseUrl: "https://x",
      model: "m",
      fetchImpl,
      sleep: noSleep,
    }).decideChoice("q", OPTIONS, FRAMING);
  assert.deepEqual(await ask(blocked.fetchImpl, "google"), { answer: null, inputTokens: 0 });
  const broken = server(json({ error: { code: "invalid", message: "bad request" } }, 400));
  await assert.rejects(ask(broken.fetchImpl, "google"), DecisionCallError);
  // A vendor that never refuses has no such answer to give.
  const other = server(json({ error: { code: "safety" } }, 400));
  await assert.rejects(ask(other.fetchImpl, "levanto"), DecisionCallError);
});

/* - Which vendor the environment selects ------------------------------------ */

test("a vendor needs only its own key, and has its address and its model", () => {
  for (const [name, variable, baseUrl, model] of [
    ["typesafe", "TYPESAFE_API_KEY", "https://api.typesafe.ai", "jev-1.14.0"],
    ["levanto", "SAGE_API_KEY", "https://sage.levanto.ai", "levanto-sage-2.1"],
    ["google", "GEMINI_API_KEY", "https://generativelanguage.googleapis.com", "gemini-decision-1"],
  ] as const) {
    assert.deepEqual(resolveDecisionEngine(cfg({ DECISION_PROVIDER: name, [variable]: "k" })), {
      name,
      apiKey: "k",
      baseUrl,
      model,
    });
    assert.equal(resolveDecisionEngine(cfg({ DECISION_PROVIDER: name })), null, name);
    assert.equal(
      resolveDecisionEngine(cfg({ DECISION_PROVIDER: name, [variable]: "REPLACE_ME" })),
      null,
      name,
    );
    // Never another vendor's key, and never another vendor.
    assert.equal(
      resolveDecisionEngine(cfg({ DECISION_PROVIDER: name, OPENAI_API_KEY: "sk" })),
      null,
      name,
    );
    assert.equal(
      resolveDecisionEngine(
        cfg({
          DECISION_PROVIDER: name,
          [variable]: "k",
          DECISION_MODEL: "another",
        }),
      )?.model,
      "another",
    );
  }
});

test("a vendor is never inferred from a key, and an unknown name selects nothing", () => {
  assert.equal(resolveDecisionEngine(cfg({ SAGE_API_KEY: "k", TYPESAFE_API_KEY: "k" })), null);
  for (const name of ["jev", "sage", "system-one", "gemini"])
    assert.equal(
      resolveDecisionEngine(
        cfg({ DECISION_PROVIDER: name, OPENAI_API_KEY: "sk", SAGE_API_KEY: "k" }),
      ),
      null,
      name,
    );
});

test("a vendor's key is not sent to another address", () => {
  for (const [name, variable] of [
    ["openai", "OPENAI_API_KEY"],
    ["typesafe", "TYPESAFE_API_KEY"],
  ]) {
    const env = { DECISION_PROVIDER: name, [variable]: "vendor", DECISION_BASE_URL: "https://gw" };
    assert.equal(resolveDecisionEngine(cfg(env)), null, name);
    assert.equal(resolveDecisionEngine(cfg({ ...env, DECISION_API_KEY: "own" }))?.apiKey, "own");
    assert.equal(
      resolveDecisionEngine(cfg({ ...env, DECISION_API_KEY: "own" }))?.baseUrl,
      "https://gw",
    );
  }
});

test("SAGE_BASE_URL is Sage's address, whether the settings or an organization's routing names it", () => {
  const EU = "https://eu.sage.example";
  const sage = { SAGE_API_KEY: "sage-key", SAGE_BASE_URL: EU };
  const reached = (env: Record<string, string>, vendor?: "levanto" | "typesafe") => {
    const engine = resolveDecisionEngine(cfg(env), vendor);
    return engine && { apiKey: engine.apiKey, baseUrl: engine.baseUrl };
  };
  const named = { ...sage, DECISION_PROVIDER: "levanto" };
  assert.deepEqual(reached(named), { apiKey: "sage-key", baseUrl: EU });
  // Its own key for the configured vendor does not move the call to Sage's default address.
  assert.deepEqual(reached({ ...named, DECISION_API_KEY: "own" }), { apiKey: "own", baseUrl: EU });
  // Routed: the general address and key belong to the vendor the settings name.
  const routed = { ...sage, DECISION_BASE_URL: "https://gw", DECISION_API_KEY: "own" };
  assert.deepEqual(reached(routed, "levanto"), { apiKey: "sage-key", baseUrl: EU });
  // It is no other vendor's address.
  assert.deepEqual(reached({ ...sage, TYPESAFE_API_KEY: "ts" }, "typesafe"), {
    apiKey: "ts",
    baseUrl: "https://api.typesafe.ai",
  });
});

test("DECISION_BASE_URL wins over SAGE_BASE_URL when the settings name Sage, and takes only its own key", () => {
  const env = {
    DECISION_PROVIDER: "levanto",
    SAGE_API_KEY: "sage-key",
    SAGE_BASE_URL: "https://eu.sage.example",
    DECISION_BASE_URL: "https://gw",
  };
  assert.equal(resolveDecisionEngine(cfg(env)), null);
  const engine = resolveDecisionEngine(cfg({ ...env, DECISION_API_KEY: "own" }));
  assert.deepEqual([engine?.apiKey, engine?.baseUrl], ["own", "https://gw"]);
});

test("SAGE_BASE_URL: blank is unset, and a value that is not an http address stops the start", () => {
  const env = { DECISION_PROVIDER: "levanto", SAGE_API_KEY: "k" };
  assert.equal(
    resolveDecisionEngine(cfg({ ...env, SAGE_BASE_URL: " " }))?.baseUrl,
    "https://sage.levanto.ai",
  );
  for (const bad of ["eu.sage.levanto.ai", "ftp://eu.sage.levanto.ai"])
    assert.throws(() => cfg({ ...env, SAGE_BASE_URL: bad }), /SAGE_BASE_URL/, bad);
});

test("a custom server needs its address and its model; the key is optional", () => {
  const env = {
    DECISION_PROVIDER: "custom",
    DECISION_BASE_URL: "https://decide.test",
    DECISION_MODEL: "decider-1",
  };
  assert.deepEqual(resolveDecisionEngine(cfg(env)), {
    name: "custom",
    apiKey: "",
    baseUrl: "https://decide.test",
    model: "decider-1",
  });
  assert.equal(resolveDecisionEngine(cfg({ ...env, DECISION_BASE_URL: undefined })), null);
  assert.equal(resolveDecisionEngine(cfg({ ...env, DECISION_MODEL: undefined })), null);
});

test("unset, and openai by name, are OpenAI's Decisions API as before", () => {
  for (const env of [{}, { DECISION_PROVIDER: "openai" }])
    assert.deepEqual(
      resolveDecisionEngine(
        cfg({
          ...env,
          OPENAI_API_KEY: "sk",
          OPENAI_BASE_URL: "https://gw.example",
          OPENAI_DECISIONS_MODEL: "gpt-old",
        }),
      ),
      { name: "openai", apiKey: "sk", baseUrl: "https://gw.example", model: "gpt-old" },
    );
});

test("a decision model's price: MODEL_PRICES, the vendor's list price, else the fallback rate", () => {
  assert.equal(usdPerInputToken("openai", cfg({})), OPENAI_USD_PER_INPUT_TOKEN);
  assert.equal(usdPerInputToken("typesafe", cfg({})), 0.042 / 1_000_000);
  assert.equal(usdPerInputToken("levanto", cfg({})), 0.1 / 1_000_000);
  assert.equal(usdPerInputToken("google", cfg({})), 0.1 / 1_000_000);
  assert.equal(
    usdPerInputToken(
      "levanto",
      cfg({
        MODEL_PRICES: JSON.stringify({ "levanto-sage-2.1": { input: 0.03, output: 10 } }),
      }),
    ),
    0.03 / 1_000_000,
  );
  for (const [vendor, DECISION_MODEL] of [
    ["typesafe", "jev-next"],
    ["custom", "x"],
  ] as const) {
    const named = cfg({ DECISION_PROVIDER: vendor, DECISION_MODEL });
    assert.equal(usdPerInputToken(vendor, named), 5 / 1_000_000);
  }
});

test("a named OpenAI decision model has its own price, its list price, or the fallback rate", () => {
  const priced = (env: Record<string, string>) => usdPerInputToken("openai", cfg(env));
  const MODEL_PRICES = JSON.stringify({ "gpt-big": { input: 8, output: 0 } });
  for (const name of ["OPENAI_DECISIONS_MODEL", "DECISION_MODEL"]) {
    assert.equal(priced({ [name]: "gpt-big", MODEL_PRICES }), 8 / 1_000_000, name);
    assert.equal(priced({ [name]: "gpt-big" }), 5 / 1_000_000, name);
    // The price the text features' budgets have for it: dearer or cheaper than the fallback.
    assert.equal(priced({ [name]: "gpt-5.4-pro" }), 30 / 1_000_000, name);
    assert.equal(priced({ [name]: "gpt-6.2-sol" }), 2 / 1_000_000, name);
    assert.equal(priced({ [name]: "openai/gpt-6.2-sol" }), 2 / 1_000_000, name);
    assert.equal(priced({ [name]: OPENAI_DECISIONS_MODEL }), OPENAI_USD_PER_INPUT_TOKEN, name);
    // A gateway's id is priced as the model behind it.
    const gateway = (model: string) => priced({ [name]: `openai/${model}`, MODEL_PRICES });
    assert.equal(gateway(OPENAI_DECISIONS_MODEL), OPENAI_USD_PER_INPUT_TOKEN, name);
    assert.equal(gateway("gpt-big"), 8 / 1_000_000, name);
  }
});

test("a vendor named for an organization has its own model's price, not the deployment's", () => {
  const config = cfg({
    DECISION_PROVIDER: "custom",
    DECISION_BASE_URL: "https://decide.internal",
    DECISION_MODEL: "own-model",
    MODEL_PRICES: JSON.stringify({ "own-model": { input: 0, output: 0 } }),
  });
  assert.equal(usdPerInputToken("custom", config), 0);
  assert.equal(usdPerInputToken("levanto", config), 0.1 / 1_000_000);
  assert.equal(usdPerInputToken("openai", config), OPENAI_USD_PER_INPUT_TOKEN);
});

const LEVANTO = { DECISION_PROVIDER: "levanto", SAGE_API_KEY: "sage-key" };

/* - The judge over it ------------------------------------------------------ */

const entry = (id: string, description: string): CorpusEntry => ({
  entryId: id,
  name: id,
  searchable: description,
  description,
  source: "runtime",
  matchesAgentDescription: false,
  tags: [],
});
const CORPUS = [entry("a", "Alpha tool"), entry("b", "Beta tool")];
const CASE = (id: string): JudgeCase => ({
  id,
  query: "find alpha",
  shortlist: [],
  assumed: "",
  stratum: "disputed",
});

test("the judge runs on a named vendor, and abstains below its threshold", async () => {
  const { seen, fetchImpl } = server(
    answer({ t0: 0.95, t1: 0.05 }),
    answer({ t0: 0.75, t1: 0.25 }),
  );
  const judge = judgeFromConfig(cfg(LEVANTO), {
    feature: "match_quality_judge",
    fetchImpl,
    sleep: noSleep,
  });
  assert.ok(judge);
  assert.equal(judge.model, "levanto-sage-2.1");
  const verdicts = await judge.judge([CASE("1"), CASE("2")], CORPUS);
  assert.equal(seen.length, 2);
  const byId = new Map(verdicts.map((verdict) => [verdict.id, verdict]));
  assert.equal(byId.get("1")?.entryId, "a");
  assert.equal(byId.get("2")?.entryId, "");
  assert.equal(byId.get("2")?.confidence, 0.75);
});

test("a threshold measured on one model holds for that exact model, and a setting wins", async () => {
  const answered = async (confidence: number, env: Record<string, string>) => {
    const { fetchImpl } = server(answer({ t0: confidence, t1: 1 - confidence }));
    const judge = judgeFromConfig(cfg(env), {
      feature: "match_quality_judge",
      fetchImpl,
      sleep: noSleep,
    });
    const [verdict] = (await judge?.judge([CASE("1")], CORPUS)) ?? [];
    assert.ok(verdict);
    return verdict.entryId === "a";
  };
  const sage = (model: string) => ({ ...LEVANTO, DECISION_MODEL: model });
  assert.equal(await answered(0.85, sage("levanto-sage-2.1")), true);
  assert.equal(await answered(0.75, sage("levanto-sage-2.1")), false);
  // Another release, or a model nobody measured, is held to 0.9.
  for (const model of ["levanto-sage-2", "levanto-sage-2.2", "levanto-sage-2.1-mini"]) {
    assert.equal(await answered(0.85, sage(model)), false, model);
    assert.equal(await answered(0.95, sage(model)), true, model);
  }
  assert.equal(
    await answered(0.85, { DECISION_PROVIDER: "typesafe", TYPESAFE_API_KEY: "k" }),
    false,
  );
  for (const [name, value] of [
    ["DECISION_MIN_CONFIDENCE", "0.9"],
    ["DECISION_MIN_CONFIDENCE_BY_VENDOR", "levanto=0.9"],
  ]) {
    assert.equal(await answered(0.85, { ...sage("levanto-sage-2.1"), [name]: value }), false, name);
  }
});

test("the judge's log lines name the vendor that answered, and OpenAI's keep their words", async () => {
  const lines: Array<{ fields: Record<string, unknown>; message: string }> = [];
  const log = {
    info: (fields: Record<string, unknown>, message: string) =>
      void lines.push({ fields, message }),
    warn: (fields: Record<string, unknown>, message: string) =>
      void lines.push({ fields, message }),
  };
  const run = async (label: string | undefined) => {
    lines.length = 0;
    const engine = judgeEngineOver(
      {
        decideChoice: async () => ({
          answer: { choice: "a", confidence: 0.95, probabilities: { a: 0.95, b: 0.05 } },
          inputTokens: 10,
        }),
      },
      "m",
      { ...(label ? { label } : {}), log },
    );
    await engine.judge([CASE("1")], CORPUS);
    return lines.map((line) => [line.message, line.fields.vendor]);
  };
  assert.deepEqual(await run("Levanto (Sage)"), [["decision judging finished", "Levanto (Sage)"]]);
  assert.deepEqual(await run(undefined), [["openai judging finished", "OpenAI"]]);
});

test("DECISION_MIN_CONFIDENCE sets the threshold of the configured vendor", async () => {
  const { fetchImpl } = server(answer({ t0: 0.7, t1: 0.3 }));
  const judge = judgeFromConfig(cfg({ ...LEVANTO, DECISION_MIN_CONFIDENCE: "0.6" }), {
    feature: "match_quality_judge",
    fetchImpl,
    sleep: noSleep,
  });
  const [verdict] = (await judge?.judge([CASE("1")], CORPUS)) ?? [];
  assert.equal(verdict?.entryId, "a");
});

test("DECISION_MIN_CONFIDENCE is the configured vendor's only: another organization's vendor keeps its own", async () => {
  const { fetchImpl } = server(answer({ t0: 0.7, t1: 0.3 }));
  // The deployment names OpenAI and sets it to 0.6; an organization routed to Sage keeps Sage's own threshold.
  const judge = judgeFromConfig(
    cfg({ OPENAI_API_KEY: "sk-openai", SAGE_API_KEY: "sage-key", DECISION_MIN_CONFIDENCE: "0.6" }),
    { feature: "match_quality_judge", vendor: "levanto", fetchImpl, sleep: noSleep },
  );
  const [verdict] = (await judge?.judge([CASE("1")], CORPUS)) ?? [];
  assert.equal(verdict?.entryId, "");
});

test("DECISION_MIN_CONFIDENCE_BY_VENDOR sets one vendor's threshold, whichever the deployment names", async () => {
  const { fetchImpl } = server(answer({ t0: 0.7, t1: 0.3 }));
  const judge = judgeFromConfig(
    cfg({
      OPENAI_API_KEY: "sk-openai",
      SAGE_API_KEY: "sage-key",
      DECISION_MIN_CONFIDENCE: "0.8",
      DECISION_MIN_CONFIDENCE_BY_VENDOR: "levanto=0.6, openai=0.8",
    }),
    { feature: "match_quality_judge", vendor: "levanto", fetchImpl, sleep: noSleep },
  );
  const [verdict] = (await judge?.judge([CASE("1")], CORPUS)) ?? [];
  assert.equal(verdict?.entryId, "a");
});

test("DECISION_MIN_CONFIDENCE_BY_VENDOR refuses a value that is not vendor=share pairs", () => {
  assert.throws(() => cfg({ DECISION_MIN_CONFIDENCE_BY_VENDOR: "levanto:0.6" }));
  assert.throws(() => cfg({ DECISION_MIN_CONFIDENCE_BY_VENDOR: "levanto=1.5" }));
});

test("without a usable engine there is no judge", () => {
  assert.equal(judgeFromConfig(cfg({}), { feature: "match_quality_judge" }), null);
  assert.equal(
    judgeFromConfig(cfg({ DECISION_PROVIDER: "levanto" }), { feature: "match_quality_judge" }),
    null,
  );
});
