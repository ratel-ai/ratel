import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_TRACE_FACETS } from "@/lib/synthesis/traces/queries";
import { resolveOperationsView, resolveSpanListView } from "@/lib/synthesis/traces/view";
import {
  filterChips,
  filterFields,
  groupedSpanOptions,
  hasFilters,
  packFilter,
  rollupFilterQuery,
  searchFromTraceFilter,
  searchText,
  tabSearch,
  traceFilterFromSearch,
  withFilterToggled,
  withoutChip,
  withoutFilters,
  withoutRollupFilters,
  withRangePreset,
  withSearchText,
} from "./filters";

const params = (search: string) => new URLSearchParams(search);

test("every narrowing parameter becomes a chip, so no filter hides", () => {
  const chips = filterChips(
    "runs",
    "?range=7d&errorOnly=1&facetModel=gpt-5&facetModel=claude-sonnet&tool=lookup_order&facetArm=candidate&experiment=rank&minDurationMs=500&facetStatus=2&rootName=agent&cursor=x",
  );
  assert.deepEqual(
    chips.map((chip) => `${chip.field} ${chip.value}`),
    [
      "Status is Failed",
      "Run name contains agent",
      "Step status is Failed",
      "Model is gpt-5, claude-sonnet",
      "Tool is lookup_order",
      "Experiment contains rank",
      "Variant is candidate",
      "Duration over 500\u00a0ms",
    ],
  );
});

test("exact experiment links read as exact, and removing the last tag drops exactTags", () => {
  const search = "?experiment=ranking-v2&arm=candidate&exactTags=1";
  const chips = filterChips("runs", search);
  assert.deepEqual(
    chips.map((chip) => chip.field),
    ["Experiment is", "Variant is"],
  );
  const withoutExperiment = withoutChip(search, chips[0]);
  assert.equal(params(withoutExperiment).get("exactTags"), "1", "the variant is still exact");
  const withoutBoth = withoutChip(withoutExperiment, chips[1]);
  assert.equal(params(withoutBoth).has("exactTags"), false);
});

test("removing a chip drops the page cursor and the open row, and keeps the rest", () => {
  const search = "?range=30d&errorOnly=1&tool=x&cursor=abc&peek=t1&sort=cost";
  const next = params(withoutChip(search, { params: ["errorOnly"] }));
  assert.equal(next.has("errorOnly"), false);
  assert.equal(next.get("tool"), "x");
  assert.equal(next.get("range"), "30d");
  assert.equal(next.get("sort"), "cost");
  assert.equal(next.has("cursor"), false);
  assert.equal(next.has("peek"), false);
});

test("measures read as ranges in plain units", () => {
  const chips = filterChips("spans", "?minTokens=1000&maxTokens=50&maxCostUsd=0.5&scope=root");
  assert.deepEqual(
    chips.map((chip) => `${chip.field} ${chip.value}`),
    ["Tokens 50 to 1,000", "Cost under $0.50", "Showing top-level steps only"],
  );
  assert.deepEqual(chips[0].params, ["minTokens", "maxTokens"]);
});

test("logs only show the filters that narrow logs", () => {
  const chips = filterChips("logs", "?experiment=rank&tracelessOnly=1&tool=x&name=outcome");
  assert.deepEqual(
    chips.map((chip) => `${chip.field} ${chip.value}`),
    ["Experiment contains rank", "Showing logs without a run"],
  );
  assert.equal(
    searchText("logs", "?eventName=ratel.experiment"),
    "ratel.experiment",
    "the v1 event-name param still fills the box",
  );
});

test("clear filters keeps the window, sort, view options and the compare selection", () => {
  const search =
    "?range=custom&from=2026-10-01&to=2026-10-09&sort=duration&columns=experiment&compare=a&name=x&errorOnly=1&facetModel=m";
  const next = params(withoutFilters("runs", search));
  assert.deepEqual([...next.keys()], ["range", "from", "to", "sort", "columns", "compare"]);
  assert.equal(hasFilters("runs", search), true);
  assert.equal(hasFilters("runs", withoutFilters("runs", search)), false);
  assert.equal(
    hasFilters("runs", "?range=7d&exactTags=1"),
    false,
    "exactTags alone narrows nothing",
  );
});

test("the search box writes the name filter and Logs retire the old event-name param", () => {
  assert.equal(searchText("runs", "?name=%20lookup%20"), "lookup");
  assert.equal(
    params(withSearchText("runs", "?range=7d&cursor=c", "  support ")).get("name"),
    "support",
  );
  assert.equal(params(withSearchText("runs", "?name=x", "")).has("name"), false);
  const logs = params(withSearchText("logs", "?eventName=old", "outcome"));
  assert.equal(logs.get("name"), "outcome");
  assert.equal(logs.has("eventName"), false);
});

test("the add-filter popover offers the values seen in the window, with counts only in the span unit", () => {
  const facets = {
    ...EMPTY_TRACE_FACETS,
    model: [{ value: "claude-sonnet", count: 60 }],
    tool: [
      { value: "lookup_order", count: 45 },
      { value: "search_docs", count: 15 },
    ],
    name: [{ value: "chat", count: 3 }],
  };
  const runs = filterFields("runs", "?facetModel=gpt-5", facets);
  assert.deepEqual(
    runs.map((field) => field.label),
    ["Status", "Model", "Tool"],
    "empty fields are left out; Status is always offered",
  );
  const model = runs.find((field) => field.id === "model")!;
  assert.deepEqual(
    model.options.map((option) => [option.value, option.selected, option.count]),
    [
      ["gpt-5", true, undefined],
      ["claude-sonnet", false, undefined],
    ],
    "a selected value missing from the facet stays pickable",
  );
  const spans = filterFields("spans", "", facets);
  assert.deepEqual(
    spans.map((field) => field.label),
    ["Status", "Model", "Tool", "Step name"],
  );
  assert.equal(spans.find((field) => field.id === "tool")!.options[0].count, 45);
});

test("toggling a value adds or removes it; single-value fields replace", () => {
  let search = withFilterToggled("runs", "?peek=x", "model", "gpt-5");
  search = withFilterToggled("runs", search, "model", "claude-sonnet");
  assert.deepEqual(params(search).getAll("facetModel"), ["gpt-5", "claude-sonnet"]);
  search = withFilterToggled("runs", search, "model", "gpt-5");
  assert.deepEqual(params(search).getAll("facetModel"), ["claude-sonnet"]);
  search = withFilterToggled("runs", search, "tool", "a");
  search = withFilterToggled("runs", search, "tool", "b");
  assert.equal(params(search).get("tool"), "b");
  search = withFilterToggled("runs", search, "status", "failed");
  assert.equal(params(search).get("errorOnly"), "1");
  search = withFilterToggled("runs", search, "status", "failed");
  assert.equal(params(search).has("errorOnly"), false);
  assert.equal(
    params(withFilterToggled("logs", "", "experiment", "rank")).get("experiment"),
    "rank",
  );
  assert.equal(
    params(withFilterToggled("runs", "", "experiment", "rank")).get("facetExperiment"),
    "rank",
  );
  assert.equal(params(withFilterToggled("logs", "", "unlinked", "1")).get("tracelessOnly"), "1");
});

test("a preset window replaces custom days; switching tabs leaves the page and open row behind", () => {
  const preset = params(
    withRangePreset("?range=custom&from=2026-10-01&to=2026-10-02&cursor=c", "30d"),
  );
  assert.equal(preset.get("range"), "30d");
  assert.equal(preset.has("from"), false);
  assert.equal(preset.has("cursor"), false);
  assert.equal(tabSearch("?range=7d&tool=x&cursor=c&peek=p"), "?range=7d&tool=x");
});

test("grouped Spans apply the variant and top-level filters their chips show", () => {
  const query = {
    range: "7d",
    groupBy: "tool",
    scope: "root",
    arm: "candidate ",
    experiment: "rank",
    exactTags: "1",
  };
  const now = new Date("2026-10-15T12:00:00.000Z");
  const list = resolveSpanListView(query, now).queryOptions;
  const grouped = resolveOperationsView(query, now).queryOptions;
  assert.equal("arm" in grouped, false, "the operations view alone drops the variant");
  const options = groupedSpanOptions(grouped, list);
  assert.equal(options.scope, "root");
  assert.equal(options.arm, "candidate ", "exact tags keep the value as the list reads it");
  assert.equal(options.experiment, "rank");
  assert.equal(options.groupBy, "tool");
  assert.deepEqual(
    filterChips("spans", "?scope=root&arm=candidate&exactTags=1").map(
      (chip) => `${chip.field} ${chip.value}`,
    ),
    ["Variant is candidate", "Showing top-level steps only"],
    "and those are exactly the chips the bar shows",
  );
});

test("traceFilterFromSearch reads the rollup filters from the URL (RC-505)", () => {
  assert.deepEqual(
    traceFilterFromSearch(
      "?facetModel=gpt-4o&facetModel=claude&facetTool=refund&facetService=api&facetEnvironment=prod&errorOnly=1&minCostUsd=0.5&minTokens=1000&cursor=x",
    ),
    {
      models: ["gpt-4o", "claude"],
      tools: ["refund"],
      services: ["api"],
      environments: ["prod"],
      status: "failed",
      minCostUsd: 0.5,
      minTokens: 1000,
    },
  );
  assert.deepEqual(traceFilterFromSearch("?status=ok"), { status: "ok" });
  assert.deepEqual(traceFilterFromSearch("?minTokens=-3&minCostUsd=abc&facetModel=%20"), {});
  assert.deepEqual(traceFilterFromSearch(""), {});
});

test("RTL-2424: a minimum duration and time to first token survive the URL, plain and packed", () => {
  const filter = { status: "failed" as const, minDurationMs: 2000, minTtftMs: 800 };
  const search = searchFromTraceFilter(filter);
  assert.equal(search, "?status=failed&minDurationMs=2000&minTtftMs=800");
  assert.deepEqual(traceFilterFromSearch(search), filter);
  const clause = searchFromTraceFilter({ and: [{ minDurationMs: 2000 }, { minTtftMs: 800 }] });
  assert.deepEqual(traceFilterFromSearch(clause), {
    and: [{ minDurationMs: 2000 }, { minTtftMs: 800 }],
  });
  assert.deepEqual(traceFilterFromSearch(`?and=${packFilter({ minTtftMs: 800 })}`), {
    and: [{ minTtftMs: 800 }],
  });
  assert.deepEqual(
    filterChips("rollup", search).map((chip) => `${chip.field} ${chip.value}`),
    ["Status is Failed", "Duration over 2\u00a0s", "Time to first token over 800\u00a0ms"],
  );
  // A filter change keeps them: they are the rollup bar's.
  assert.equal(
    withFilterToggled("rollup", search, "model", "gpt-4o"),
    "?status=failed&minDurationMs=2000&minTtftMs=800&facetModel=gpt-4o",
  );
});

const ROLLUP_FACETS = {
  model: [{ value: "gpt-4o", count: 3 }],
  tool: [{ value: "refund", count: 2 }],
  service: [{ value: "api", count: 5 }],
  environment: [],
};

test("rollup bar (RC-506): a model or tool chip goes to the URL and reads back as a chip", () => {
  let search = withFilterToggled("rollup", "?range=7d&cursor=abc", "model", "gpt-4o");
  search = withFilterToggled("rollup", search, "tool", "refund");
  search = withFilterToggled("rollup", search, "status", "ok");
  search = withFilterToggled("rollup", search, "cost", "0.1");
  search = withFilterToggled("rollup", search, "tokens", "10000");
  assert.equal(
    search,
    "?range=7d&facetModel=gpt-4o&facetTool=refund&status=ok&minCostUsd=0.1&minTokens=10000",
  );
  assert.deepEqual(
    filterChips("rollup", search).map((chip) => `${chip.field} ${chip.value}`),
    ["Status is OK", "Model is gpt-4o", "Tool is refund", "Cost over $0.10", "Tokens over 10,000"],
  );
  assert.equal(hasFilters("rollup", search), true);
  assert.equal(withoutFilters("rollup", search), "?range=7d");
  // Toggling the same value again removes it; failed replaces ok.
  assert.equal(withFilterToggled("rollup", "?facetTool=refund", "tool", "refund"), "");
  assert.equal(withFilterToggled("rollup", "?status=ok", "status", "failed"), "?status=failed");
  assert.equal(withFilterToggled("rollup", "?errorOnly=1", "status", "failed"), "");
});

test("rollup bar (RC-506): fields come from the rollup facets, with cost and token thresholds", () => {
  const fields = filterFields("rollup", "?facetTool=refund", ROLLUP_FACETS);
  assert.deepEqual(
    fields.map((field) => field.id),
    ["status", "model", "tool", "service", "cost", "tokens"],
  );
  assert.deepEqual(
    fields.find((field) => field.id === "status")?.options.map((option) => option.label),
    ["Failed", "OK"],
  );
  assert.deepEqual(fields.find((field) => field.id === "tool")?.options, [
    { value: "refund", label: "refund", count: 2, selected: true },
  ]);
  assert.deepEqual(
    fields.find((field) => field.id === "cost")?.options.map((option) => option.label),
    ["Over $0.01", "Over $0.10", "Over $1.00"],
  );
  assert.deepEqual(
    fields.find((field) => field.id === "tokens")?.options.map((option) => option.label),
    ["Over 1,000", "Over 10,000", "Over 100,000"],
  );
});

// — RC-790: the Agent and MCP server filters, behind cloud-project-entities —

const ENTITY_SEARCH =
  "?range=7d&facetAgent=researcher&facetAgent=supervisor&facetServer=docs-mcp&facetModel=gpt-4o&cursor=abc";
const ENTITY_FACETS = {
  ...EMPTY_TRACE_FACETS,
  agent: [
    { value: "supervisor", count: 4 },
    { value: "researcher", count: 2 },
  ],
  server: [{ value: "docs-mcp", count: 3 }],
};
const ON = { entities: true };

test("with the entity filters on, facetAgent and facetServer are read, shown as chips and offered as fields", () => {
  assert.deepEqual(traceFilterFromSearch(ENTITY_SEARCH, ON), {
    models: ["gpt-4o"],
    agents: ["researcher", "supervisor"],
    mcpServers: ["docs-mcp"],
  });
  assert.deepEqual(
    filterChips("rollup", ENTITY_SEARCH, ON).map((chip) => `${chip.field} ${chip.value}`),
    ["Model is gpt-4o", "Agent is researcher, supervisor", "MCP server is docs-mcp"],
  );
  const fields = filterFields("rollup", ENTITY_SEARCH, ENTITY_FACETS, ON);
  const agent = fields.find((field) => field.id === "agent");
  assert.equal(agent?.label, "Agent");
  assert.deepEqual(
    agent?.options.map((option) => [option.value, option.count, option.selected]),
    [
      ["supervisor", 4, true],
      ["researcher", 2, true],
    ],
  );
  const server = fields.find((field) => field.id === "server");
  assert.equal(server?.label, "MCP server");
  assert.deepEqual(
    server?.options.map((option) => [option.value, option.selected]),
    [["docs-mcp", true]],
  );

  assert.equal(hasFilters("rollup", "?facetAgent=researcher", ON), true);
  assert.equal(withoutFilters("rollup", ENTITY_SEARCH, ON), "?range=7d");
  assert.equal(
    rollupFilterQuery(ENTITY_SEARCH, ON).toString(),
    "facetModel=gpt-4o&facetAgent=researcher&facetAgent=supervisor&facetServer=docs-mcp",
  );
  assert.equal(withoutRollupFilters(ENTITY_SEARCH, ON), "?range=7d&cursor=abc");
  // An entity page links to its runs with one parameter; a click adds or removes a value.
  assert.equal(
    withFilterToggled("rollup", "?range=7d", "agent", "researcher"),
    "?range=7d&facetAgent=researcher",
  );
  assert.equal(withFilterToggled("rollup", "?facetServer=docs-mcp", "server", "docs-mcp"), "");
});

test("with the entity filters off, facetAgent and facetServer are ignored and no facet shows", () => {
  for (const options of [undefined, { entities: false }]) {
    assert.deepEqual(traceFilterFromSearch(ENTITY_SEARCH, options), { models: ["gpt-4o"] });
    assert.deepEqual(
      filterChips("rollup", ENTITY_SEARCH, options).map((chip) => `${chip.field} ${chip.value}`),
      ["Model is gpt-4o"],
    );
    // Even when a caller hands the values over, the fields are not offered.
    const fields = filterFields("rollup", ENTITY_SEARCH, ENTITY_FACETS, options);
    assert.equal(
      fields.some((field) => field.id === "agent" || field.id === "server"),
      false,
    );
    assert.equal(
      hasFilters("rollup", "?facetAgent=researcher", options),
      false,
      "the list is not filtered, so its empty state is not the filtered one",
    );
    // The parameters are not this bar's: it leaves them where they are, as before the flag.
    assert.equal(
      withoutFilters("rollup", ENTITY_SEARCH, options),
      "?range=7d&facetAgent=researcher&facetAgent=supervisor&facetServer=docs-mcp",
    );
    assert.equal(rollupFilterQuery(ENTITY_SEARCH, options).toString(), "facetModel=gpt-4o");
    assert.equal(
      withoutRollupFilters(ENTITY_SEARCH, options),
      "?range=7d&facetAgent=researcher&facetAgent=supervisor&facetServer=docs-mcp&cursor=abc",
    );
  }
});

test("the conversation filter is a chip on the run list, and is no filter of the span list (AOBS-3)", () => {
  const runs = filterChips("runs", "?conversation=6b1af9ed&cursor=x");
  assert.deepEqual(
    runs.map((chip) => `${chip.field} ${chip.value}`),
    ["Conversation is 6b1af9ed"],
  );
  assert.deepEqual(filterChips("spans", "?conversation=6b1af9ed"), []);
});

test("trace properties, their absence, users, sessions and tasks go to the URL and read back (RTL-397)", () => {
  const filter = {
    users: ["u1"],
    sessions: ["s1"],
    tasks: ["checkout"],
    properties: { plan: ["pro", "team"], "org.id": ["a=b&c"] },
    withoutProperties: ["release"],
  };
  const search = searchFromTraceFilter(filter);
  assert.deepEqual(traceFilterFromSearch(search), filter);
  assert.deepEqual(
    filterChips("rollup", search).map(({ field, value }) => `${field} ${value}`),
    [
      "User is u1",
      "Session is s1",
      "Task is checkout",
      "plan is pro, team",
      "org.id is a=b&c",
      "No value of release",
    ],
  );
  assert.ok(hasFilters("rollup", "?prop.plan=pro"));
  assert.equal(withoutFilters("rollup", `${search}&range=7d`), "?range=7d");
  assert.equal(withoutRollupFilters(`${search}&sort=cost`), "?sort=cost");
  assert.deepEqual(
    traceFilterFromSearch(rollupFilterQuery(`${search}&sort=cost`).toString()),
    filter,
  );
  const [plan] = filterChips("rollup", search).filter(({ field }) => field === "plan is");
  assert.deepEqual(traceFilterFromSearch(withoutChip(search, plan)).properties, {
    "org.id": ["a=b&c"],
  });
  // A packed clause keeps them too.
  const packed = `?and=${packFilter(filter)}`;
  assert.deepEqual(traceFilterFromSearch(packed).and, [filter]);
});

test("the rollup bar offers the tasks by name when the page reads them, and shows a chosen one by name (RTL-397)", () => {
  const facets = {
    ...EMPTY_TRACE_FACETS,
    task: [
      { value: "wf-1", label: "Track a delivery", count: 0 },
      { value: "wf-2", label: "Answer a spec question", count: 0 },
    ],
  };
  const task = filterFields("rollup", "", facets).find(({ id }) => id === "task");
  assert.deepEqual(
    task?.options.map(({ value, label }) => [value, label]),
    [
      ["wf-1", "Track a delivery"],
      ["wf-2", "Answer a spec question"],
    ],
  );
  const picked = withFilterToggled("rollup", "", "task", "wf-1");
  assert.equal(picked, "?facetTask=wf-1");
  assert.deepEqual(traceFilterFromSearch(picked), { tasks: ["wf-1"] });
  const names = { taskNames: { "wf-1": "Track a delivery" } };
  assert.deepEqual(
    filterChips("rollup", picked, names).map(({ field, value }) => `${field} ${value}`),
    ["Task is Track a delivery"],
  );
  assert.equal(
    filterFields("rollup", "", EMPTY_TRACE_FACETS).some(({ id }) => id === "task"),
    false,
  );
});

// — RAT-2217: Release and Commit ————————————————————————————————————————————

const SHA_A = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const SHA_B = "0f9e8d7c6b5a0f9e8d7c6b5a0f9e8d7c6b5a0f9e";

const RELEASE_FACETS = {
  ...EMPTY_TRACE_FACETS,
  release: [
    { value: "3.11.0", count: 4 },
    { value: "3.10.2", count: 9 },
  ],
  commit: [
    { value: SHA_A, label: "v3.11.0", count: 4 },
    { value: SHA_B, label: "0f9e8d7", count: 2 },
  ],
};

test("the rollup bar offers Release and Commit, with their values in order and counts", () => {
  const fields = filterFields("rollup", "", RELEASE_FACETS);
  const ids = fields.map(({ id }) => id);
  assert.deepEqual(ids.slice(0, 3), ["status", "release", "commit"]);
  const release = fields.find(({ id }) => id === "release");
  assert.equal(release?.label, "Release");
  assert.deepEqual(
    release?.options.map(({ value, label, count }) => [value, label, count]),
    [
      ["3.11.0", "3.11.0", 4],
      ["3.10.2", "3.10.2", 9],
    ],
  );
  const commit = fields.find(({ id }) => id === "commit");
  assert.equal(commit?.label, "Commit");
  assert.deepEqual(
    commit?.options.map(({ value, label, count }) => [value, label, count]),
    [
      [SHA_A, "v3.11.0", 4],
      [SHA_B, "0f9e8d7", 2],
    ],
  );
  // A page that reads neither offers neither.
  assert.deepEqual(
    filterFields("rollup", "", EMPTY_TRACE_FACETS)
      .map(({ id }) => id)
      .filter((id) => id === "release" || id === "commit"),
    [],
  );
});

test("picking a release writes prop.release, so an old link and a pick are the same filter", () => {
  const picked = withFilterToggled("rollup", "?cursor=x", "release", "3.11.0");
  assert.equal(picked, "?prop.release=3.11.0");
  assert.deepEqual(traceFilterFromSearch(picked), { properties: { release: ["3.11.0"] } });
  const both = withFilterToggled("rollup", picked, "release", "3.10.2");
  assert.equal(both, "?prop.release=3.11.0&prop.release=3.10.2");
  assert.equal(withFilterToggled("rollup", both, "release", "3.11.0"), "?prop.release=3.10.2");
  // The old link reads as a Release chip, and the field shows its value picked.
  const link = "?prop.release=3.11.0";
  assert.deepEqual(
    filterChips("rollup", link).map(({ field, value }) => `${field} ${value}`),
    ["Release is 3.11.0"],
  );
  const release = filterFields("rollup", link, RELEASE_FACETS).find(({ id }) => id === "release");
  assert.deepEqual(
    release?.options.filter(({ selected }) => selected).map(({ value }) => value),
    ["3.11.0"],
  );
  const [chip] = filterChips("rollup", link);
  assert.equal(withoutChip(link, chip), "");
});

test("picking a commit writes facetCommit, reads back as commits, and shows the tag or short sha", () => {
  const picked = withFilterToggled("rollup", "", "commit", SHA_A);
  assert.equal(picked, `?facetCommit=${SHA_A}`);
  const two = withFilterToggled("rollup", picked, "commit", SHA_B);
  assert.deepEqual(traceFilterFromSearch(two), { commits: [SHA_A, SHA_B] });
  assert.ok(hasFilters("rollup", picked));
  assert.equal(withoutFilters("rollup", `${two}&range=7d`), "?range=7d");
  assert.equal(withoutRollupFilters(`${two}&sort=cost`), "?sort=cost");
  assert.equal(rollupFilterQuery(`${two}&sort=cost`).toString(), two.slice(1));
  // With the page's commits the chip says the tag; without, the short sha.
  const commitNames = { commitNames: { [SHA_A]: "v3.11.0" } };
  assert.deepEqual(
    filterChips("rollup", two, commitNames).map(({ field, value }) => `${field} ${value}`),
    ["Commit is v3.11.0, 0f9e8d7"],
  );
  assert.deepEqual(
    filterChips("rollup", picked).map(({ field, value }) => `${field} ${value}`),
    ["Commit is a1b2c3d"],
  );
  // A commit filter round-trips through the filter and a packed clause.
  const filter = { commits: [SHA_A], properties: { release: ["3.11.0"] } };
  const search = searchFromTraceFilter(filter);
  assert.deepEqual(traceFilterFromSearch(search), filter);
  assert.deepEqual(traceFilterFromSearch(`?and=${packFilter(filter)}`).and, [filter]);
});

test("a release reads as its app release in its chip (0.6.2+mac.3.12.0 → 3.12.0)", () => {
  assert.deepEqual(
    filterChips("rollup", "?prop.release=0.6.2%2Bmac.3.12.0").map(
      (chip) => `${chip.field} ${chip.value}`,
    ),
    ["Release is 3.12.0"],
  );
});
