import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CompositionPorts } from "@/lib/contracts/composition";
import { createFakeSandboxBuilder } from "@/lib/contracts/sandbox-builder.fake";
import { createFakeSimulatorModel } from "@/lib/contracts/simulator-model.fake";

process.env.RATEL_COMPOSITION = "oss";
const { createComposition } = await import("@/lib/composition");
const { ossSession } = await import("@/lib/adapters/oss/session");
const { drainSteps, jobHandlers, liveJobIds } = await import("@/lib/composition/registry");
const { allowsInward, scanEeBoundary } = await import("../../../../scripts/check-ee-boundary.mjs");

const Nothing = () => null;

/** Stand-in commercial ports so tests do not reach into ee/ through the core tree. */
const cloudPorts: CompositionPorts = {
  session: {
    async resolveSession() {
      return null;
    },
    async getOrganization() {
      return null;
    },
    async countMembers() {
      return 0;
    },
    async actingAs() {
      return { kind: "organization", targetId: "org_1", readOnly: true };
    },
  },
  entitlements: {
    planId: () => "pro",
    getLimits: () => ({
      maxProjects: 10,
      maxSkillsPerProject: 1000,
      maxMembers: 25,
      monthlyEventLimit: 5_000_000,
      embeddingMonthlyAllowanceUsd: 20,
      matchQualityRunsPerMonth: 4,
      agentHealthSignalsShown: Number.POSITIVE_INFINITY,
      agentHealthEvidenceTurns: 6,
      agentHealthWindowDays: 90,
      toolPickerMonthlyAllowanceUsd: 40,
    }),
    checkQuota: () => ({ ok: true }),
    checkMeteredFeature: () => ({ ok: true, limit: 4, used: 0, remaining: 4 }),
    async checkEventQuota() {
      return {
        ok: false,
        plan: "pro",
        limit: 5_000_000,
        used: 5_000_000,
        message: "Monthly event limit reached for your plan.",
      };
    },
    async recordEventUsage() {},
  },
  telemetry: {
    async trackEvent() {},
    reportException() {},
  },
  registry: {
    registrations: () => [
      {
        jobs: { grant_allowances: async () => "granted" },
        drainSteps: [{ name: "stripe_sync", phase: "after", run: async () => 1 }],
      },
    ],
  },
};

describe("createComposition", () => {
  it("assembles the OSS edition with the four ports", async () => {
    const composition = createComposition("oss");
    assert.equal(composition.edition, "Ratel OSS");
    assert.deepEqual(
      composition.organizationNav.map((item) => item.path),
      ["team"],
      "the open-source login's Members",
    );
    assert.deepEqual(composition.projectNav, []);
    // The open-source login (ADR-0027): Cloud never gets it, as the next test shows.
    assert.equal(composition.session, ossSession);
    assert.equal(await composition.session.actingAs(), null);
    assert.equal(composition.entitlements.planId({ id: "org" }), "oss");
    assert.deepEqual(await composition.entitlements.checkEventQuota({ id: "org" }), { ok: true });
    assert.deepEqual(composition.registry.registrations(), []);
  });

  it("never gives the Cloud edition the open-source login (ADR-0027)", () => {
    const composition = createComposition("cloud", { eeComposition: cloudPorts });
    assert.equal(composition.session, cloudPorts.session);
    assert.notEqual(composition.session, ossSession);
  });

  it("assembles the Cloud edition from the seam", async () => {
    const composition = createComposition("cloud", { eeComposition: cloudPorts });
    assert.equal(composition.edition, "Ratel");
    assert.deepEqual(composition.organizationNav, [
      {
        path: "team",
        label: "Members",
        icon: "members",
        shortcut: "m",
        keywords: ["team", "invite", "people"],
      },
      {
        path: "billing",
        label: "Billing",
        icon: "billing",
        shortcut: "b",
        keywords: ["plan", "credits", "invoices"],
      },
    ]);
    assert.deepEqual(composition.projectNav, [
      {
        id: "apis",
        label: "APIs",
        row: { in: "setup", icon: "apis", keywords: ["hosted apis", "embeddings", "tool picker"] },
        items: [
          {
            path: "models/embeddings",
            label: "Embeddings",
            icon: "embeddings",
            shortcut: "e",
            keywords: ["vectors", "usage", "api"],
          },
          {
            path: "models/tool-picker",
            label: "Tool Picker",
            icon: "tool-picker",
            shortcut: "p",
            keywords: ["pick", "routing", "decision", "api"],
          },
        ],
      },
    ]);
    assert.equal(composition.entitlements.planId({ id: "org" }), "pro");
    const quota = await composition.entitlements.checkEventQuota({ id: "org" });
    assert.equal(quota.ok, false);
    if (!quota.ok) assert.equal(quota.used, 5_000_000);
    await composition.entitlements.recordEventUsage({ id: "org" }, 12);
    const actingAs = await composition.session.actingAs();
    assert.equal(actingAs?.kind, "organization");
  });

  it("hands the edition's UI loader over, and the open-source edition has none", async () => {
    const ui = {
      RootProvider: Nothing,
      AccountMenuItems: Nothing,
      OrganizationBillingPage: Nothing,
      hiddenOrganizationNav: async () => ["billing"],
    };
    const cloud = createComposition("cloud", {
      eeComposition: { ...cloudPorts, ui: async () => ui },
    });
    assert.equal(await cloud.ui?.(), ui);
    assert.deepEqual(await (await cloud.ui?.())?.hiddenOrganizationNav?.("acme"), ["billing"]);
    assert.equal(createComposition("oss", { eeComposition: null }).ui, undefined);
  });

  it("hands the edition's connect over, and the open-source edition has none", () => {
    const lent: unknown[] = [];
    const cloud = createComposition("cloud", {
      eeComposition: { ...cloudPorts, connect: (core) => lent.push(core) },
    });
    const toolCorpus = { load: async () => [] };
    const importedRuns = {
      persist: async () => ({ ok: true as const, accepted: 0, calls: 0 }),
      requestReading: async () => {},
      enqueueJob: async () => ({ id: "j" }),
      scheduleDrain: () => {},
    };
    const onboarding = {
      createFirstProject: async () => ({ ok: false as const, error: "no" }),
      ensureSampleProject: async () => {},
    };
    cloud.connect?.({ toolCorpus, importedRuns, onboarding });
    assert.deepEqual(lent, [{ toolCorpus, importedRuns, onboarding }]);
    assert.equal(createComposition("oss", { eeComposition: null }).connect, undefined);
  });

  it("hands the edition's MCP sign-in verifier over, and the open-source edition has none", async () => {
    const mcpOAuth = {
      verifyAccessToken: async () => ({ ok: false as const, reason: "invalid" as const }),
    };
    const cloud = createComposition("cloud", { eeComposition: { ...cloudPorts, mcpOAuth } });
    assert.equal(cloud.mcpOAuth, mcpOAuth);
    assert.equal(createComposition("oss", { eeComposition: null }).mcpOAuth, undefined);
  });

  it("hands the edition's sandbox builder and simulator model over, and the open-source edition has neither", () => {
    const sandboxBuilder = createFakeSandboxBuilder();
    const simulatorModel = createFakeSimulatorModel();
    const cloud = createComposition("cloud", {
      eeComposition: { ...cloudPorts, sandboxBuilder, simulatorModel },
    });
    assert.equal(cloud.sandboxBuilder, sandboxBuilder);
    assert.equal(cloud.simulatorModel, simulatorModel);
    const oss = createComposition("oss", { eeComposition: null });
    assert.equal(oss.sandboxBuilder, undefined);
    assert.equal(oss.simulatorModel, undefined);
  });

  it("throws when a port is missing or the edition key is unknown", () => {
    assert.throws(
      () => createComposition("oss", { ports: { telemetry: undefined } }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /telemetry/);
        return true;
      },
    );
    assert.throws(
      () => createComposition("nope"),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /RATEL_COMPOSITION/);
        assert.match(error.message, /oss/);
        assert.match(error.message, /cloud/);
        return true;
      },
    );
  });

  it("adds no rail destination in either edition: Cloud's admin console is in the account menu", () => {
    assert.deepEqual(createComposition("oss").nav, []);
    assert.deepEqual(createComposition("cloud", { eeComposition: cloudPorts }).nav, []);
  });

  it("throws when cloud is requested but the seam is null", () => {
    assert.throws(
      () => createComposition("cloud", { eeComposition: null }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /excludes the commercial modules/);
        return true;
      },
    );
  });

  it("reports zero ee boundary violations on the real tree", () => {
    assert.deepEqual(scanEeBoundary(), []);
  });

  it("lets every ee route stub and the proxy stub import ee, and nothing else", () => {
    const web = new URL("../../", import.meta.url).pathname;
    assert.ok(allowsInward(`${web}app/(ee)/admin/page.tsx`));
    assert.ok(allowsInward(`${web}app/(ee)/admin/organizations/[id]/page.tsx`));
    assert.ok(allowsInward(`${web}proxy.ts`));
    assert.ok(!allowsInward(`${web}app/(app)/page.tsx`));
    assert.ok(!allowsInward(`${web}app/(ee)-other/page.tsx`));
  });
});

describe("registry root", () => {
  it("merges core and port registrations, before steps first", () => {
    const core = [
      {
        jobs: { cluster_intents: async () => "ok" },
        drainSteps: [
          { name: "prune_spans", phase: "after" as const, retentionOnly: true, run: async () => 0 },
          { name: "enqueue_folds", phase: "before" as const, run: async () => 1 },
        ],
      },
    ];
    const registrations = [...core, ...cloudPorts.registry.registrations()];
    assert.deepEqual(Object.keys(jobHandlers(registrations)).sort(), [
      "cluster_intents",
      "grant_allowances",
    ]);
    assert.deepEqual(
      drainSteps(registrations).map((s) => s.name),
      ["enqueue_folds", "prune_spans", "stripe_sync"],
    );
  });

  it("the core modules landed so far register their jobs and steps in layer order", () => {
    assert.deepEqual(Object.keys(jobHandlers()).sort(), [
      "advance_harness_run",
      "agent_run",
      "assign_topics",
      "backfill_turn_sources",
      "build_trace_turns",
      "categorize_queries",
      "cluster_intents",
      "compute_trace_signals",
      "craft_tools",
      "draft_fix",
      "explore_tool_usage",
      "fill_trace_properties",
      "fold_intent_graph",
      "judge_session_issues",
      "label_workflows",
      "match_quality_run",
      "mcp_server_build",
      "propose_prompt_edits",
      "reconcile_fix_requests",
      "refresh_task_eval_set",
      "repository_before_after",
      "repository_detect",
      "repository_sandbox_build",
      "repository_source_build",
      "sandbox_image_build",
      "score_tasks",
      "simulate_fix_eval",
      "simulate_task_eval",
      "what_if_step",
    ]);
    // Before-steps in layer order: the ledger's build, then each reading's enqueue, so one tick
    // can carry events through turns, recurring asks, the graph and the engine, then the daily
    // task-score sweep, as upstream orders them. After-steps are
    // the retention passes, ingest first, then the signal sweep and the trace-summary refresh.
    // What-if's prune runs with retention off: a timed-out run must free its budget hold. The
    // ingest queue (ADR-0009) reaps and reports first, and drains and prunes with ingest's steps,
    // whatever retention says. The alert history's prune is the views' last step, with retention
    // off as well: it is the alerts' own log and outbox.
    assert.deepEqual(
      drainSteps().map((s) => `${s.phase}:${s.name}${s.retentionOnly ? ":retention" : ""}`),
      [
        "before:ingest_batches_reap",
        "before:ingest_queue_depth",
        "before:trace_turns_build_enqueue",
        "before:turn_sources_backfill_enqueue",
        "before:query_categorizations_enqueue",
        "before:intent_graph_fold_enqueue",
        "before:intent_engine_enqueue",
        "before:agent_system_routines_install",
        "before:agent_events_collect",
        "before:agent_routines_due",
        "before:agent_routines_triggered",
        "before:task_scores_enqueue",
        "before:sandbox_builds",
        "before:sandbox_runs",
        "before:sandbox_run_tasks",
        "before:sandbox_snapshots",
        "before:alerts_evaluate",
        "before:eval_experiments",
        "before:mcp_server_builds",
        "before:harness_runs",
        "before:harness_round_costs",
        "after:runtime_event_rejects_prune:retention",
        "after:ingest_batches_drain",
        "after:ingest_batches_prune",
        "after:intent_graph_revisions_prune:retention",
        "after:intent_engine_expire:retention",
        "after:trace_signal_sweep",
        "after:otlp_raw_prune",
        "after:trace_summary_refresh",
        "after:quality_snapshot_refresh",
        "after:match_quality_sweep",
        "after:agent_events_prune",
        // RTL-2428: an incident's investigation and its Slack reply, behind `alertInvestigation`.
        "after:alert_investigations",
        // RTL-2304: ends the sandbox tests of fixes whose two eval runs ended.
        "after:fix_tests",
        "after:what_if_prune",
        "after:code_agent_links",
        "after:code_mcp_server_links",
        "after:trace_commits",
        "after:pull_request_checks",
        "after:simulated_sandbox_builds",
        "after:tool_recordings",
        "after:github_events_sweep",
        "after:scorers_sweep",
        "after:alert_events_prune",
        "after:alert_incidents_prune",
        // RTL-2685: self-healing scores live tasks, finds the live texts, then judges the day.
        "after:harness_live_scores",
        "after:harness_live_texts",
        "after:harness_watch",
        "after:clickhouse_project_deletes",
        "after:clickhouse_agent_run_rollup",
        "after:clickhouse_agent_run_prune",
        "after:clickhouse_retention:retention",
      ],
    );
  });

  it("loading the registry adds What-if's reader to the eval gate's daily budget", async () => {
    const { evalGateSeams } = await import("@/lib/views/eval-gate/seams");
    const { whatIfSpendSince } = await import("@/lib/views/session-replay/spend");
    assert.ok(evalGateSeams.spendSince.includes(whatIfSpendSince));
    assert.equal(evalGateSeams.spendSince.filter((read) => read === whatIfSpendSince).length, 1);
  });

  it("refuses a job kind or drain step registered twice", () => {
    const twice = [{ jobs: { a: async () => 1 } }, { jobs: { a: async () => 2 } }];
    assert.throws(() => jobHandlers(twice), /job kind registered twice: a/);
    const steps = [
      { drainSteps: [{ name: "s", phase: "before" as const, run: async () => 1 }] },
      { drainSteps: [{ name: "s", phase: "after" as const, run: async () => 1 }] },
    ];
    assert.throws(() => drainSteps(steps), /drain step registered twice: s/);
  });
});

it("live job ids are the union of what registrations vouch for; a failed read vouches for none", async () => {
  const ids = await liveJobIds([
    { liveJobs: async () => ["a", "b"] },
    {},
    {
      liveJobs: async () => {
        throw new Error("read failed");
      },
    },
    { liveJobs: async () => ["b", "c"] },
  ]);
  assert.deepEqual(ids.sort(), ["a", "b", "c"]);
});
