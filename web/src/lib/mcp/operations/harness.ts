import { z } from "zod";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError, notFound } from "@/lib/mcp/errors";
import {
  CONTENT_WITHHELD_HINT,
  defaultContentAccessDeps,
  mayReadContent,
} from "@/lib/mcp/operations/content-access";
import { requester } from "@/lib/mcp/operations/evals";
import { projectScoped, uuidParam } from "@/lib/mcp/operations/params";
import { enabledForCaller } from "@/lib/mcp/operations/session-issue-tools";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { capRows, limitParam, round, TruncationTracker } from "@/lib/mcp/serialize";
import { getDb } from "@/lib/platform/db/client";
import type { FeatureFlagDeps } from "@/lib/platform/experimental-features";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { wilsonInterval } from "@/lib/readings/stats";
import { changedCases, contributionOf, type Share } from "@/lib/views/harness/contribution";
import { harnessEnabledForProject } from "@/lib/views/harness/gate";
import { playbookSection } from "@/lib/views/harness/playbook";
import {
  armResultsOf,
  candidatesOf,
  candidateTexts,
  getHarnessRun,
  type HarnessDb,
  listHarnessRuns,
} from "@/lib/views/harness/queries";
import type {
  HarnessArmResultRow,
  HarnessCandidateRow,
  HarnessRunRow,
} from "@/lib/views/harness/schema";
import {
  type ShipDeps,
  type ShipResult,
  type ShipState,
  shipHarnessCandidate,
  shipStatesOf,
  withdrawPlaybook,
} from "@/lib/views/harness/ship";
import { type StartHarnessDeps, startHarnessRun } from "@/lib/views/harness/start";
import {
  type LiveTrack,
  liveTrackDeps,
  loadLiveTrack,
  type Sides,
  type TrackDeps,
} from "@/lib/views/harness/track";
import type { ArmName, HarnessMethodId } from "@/lib/views/harness/types";
import { liveShipDeps, liveStartDeps } from "@/lib/views/harness/wiring";

/**
 * The Harness optimizer as tools (ADR-0039, `harness`): start a run, list the runs, read one
 * with its candidates, its arms and what each candidate adds, approve and ship a
 * candidate, and take the live playbook back. A candidate is learned from captured
 * text, so its text follows `content-access.ts`.
 */

export type HarnessOperationDeps = {
  db: () => HarnessDb;
  enabled: (projectId: string) => Promise<boolean>;
  start: () => StartHarnessDeps;
  ship: () => ShipDeps;
  track: () => TrackDeps;
  organizationIdOf: (projectId: string) => Promise<string | null>;
  contentOptIn: (projectId: string) => Promise<boolean>;
};

const liveDeps: HarnessOperationDeps = {
  db: getDb,
  enabled: (projectId) => harnessEnabledForProject(projectId),
  start: liveStartDeps,
  ship: liveShipDeps,
  track: () => liveTrackDeps(),
  organizationIdOf: async (projectId) => (await getOrganizationByProjectId(projectId))?.id ?? null,
  ...defaultContentAccessDeps,
};

const METHOD_IDS = ["gepa", "ace"] as const satisfies readonly HarnessMethodId[];
const ARM_ORDER: readonly ArmName[] = ["baseline", "prompt", "playbook", "both"];

/** Whether the harness tools exist for this caller: `harness` of its organization. */
export function harnessForCaller(
  auth: McpAuthContext,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return enabledForCaller("harness", auth, deps);
}

export function harnessOperations(deps: HarnessOperationDeps = liveDeps): McpOperation[] {
  return [
    defineOperation({
      id: "start_harness_run",
      domain: "writes",
      title: "Start a harness run",
      description:
        "Learn from the project's traces and score the result on cases that no method saw: gepa rewrites a Catalog prompt, ace builds a playbook of lessons. Returns at once; the run takes hours and spends the daily model budget, and sandbox runs when the project's own agent scores it. Publishes nothing. Read it with get_harness_run.",
      keywords: ["optimize prompt", "gepa", "ace", "playbook", "learn from traces"],
      scope: "project",
      mutates: true,
      apiKeyScope: "evals:write",
      params: z.object({
        ...projectScoped,
        methods: z.array(z.enum(METHOD_IDS)).min(1).max(METHOD_IDS.length),
        promptId: uuidParam()
          .optional()
          .describe(
            "The Catalog prompt to improve, from list_prompts. gepa needs it. Leave out when the prompt is only in the agent's code: then only ace can run.",
          ),
        eval: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "The eval that scores, by name or id. Default: the one that covers the prompt.",
          ),
        splitFrom: uuidParam()
          .optional()
          .describe("An earlier harness run: use its cases, so the two results compare."),
      }),
      async execute(ctx, params) {
        await requireEnabled(deps, ctx);
        const organizationId = ctx.organizationId ?? (await deps.organizationIdOf(ctx.projectId));
        if (!organizationId) throw notFound("project");
        const started = await startHarnessRun(
          {
            subject: { projectId: ctx.projectId, organizationId },
            methods: params.methods,
            ...(params.promptId ? { promptId: params.promptId } : {}),
            ...(params.eval ? { evalName: params.eval } : {}),
            ...(params.splitFrom ? { splitFrom: params.splitFrom } : {}),
            startedBy: requester(ctx.auth),
          },
          deps.start(),
        );
        if (!started.ok) throw refusal(started);
        return {
          data: { run: runView(started.run) },
          hint: "get_harness_run reads its progress and, when it ends, its arms.",
        };
      },
    }),
    defineOperation({
      id: "approve_harness_candidate",
      domain: "writes",
      title: "Approve and ship a harness candidate",
      description:
        "Put a candidate of a finished harness run live. A prompt becomes the next live version of its Catalog prompt, if the version that the run improved is still live. A playbook replaces the live playbook of the project (playbook in GET /v1/agent-config). It changes what the live agent reads: call it only after a person read the text and the worse cases and said yes. The project agent cannot approve.",
      keywords: ["ship prompt", "ship playbook", "approve candidate", "publish harness candidate"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        candidateId: uuidParam().describe("The candidate id, from get_harness_run."),
      }),
      async execute(ctx, { candidateId }) {
        await requireEnabled(deps, ctx);
        requirePerson(ctx, "approve a harness candidate");
        const shipped = await shipHarnessCandidate(
          { projectId: ctx.projectId, candidateId, actor: requester(ctx.auth) },
          deps.ship(),
        );
        if (!shipped.ok) throw shipRefusal(shipped);
        const { shipment, already } = shipped;
        return {
          data: {
            candidateId,
            kind: shipment.kind,
            version: shipment.version,
            shippedAt: shipment.shippedAt.toISOString(),
            already,
          },
          hint:
            shipment.kind === "playbook"
              ? "The agent must add playbook.text of GET /v1/agent-config to its system prompt."
              : "publish_prompt with the older version restores the prompt.",
        };
      },
    }),
    defineOperation({
      id: "withdraw_harness_playbook",
      domain: "writes",
      title: "Withdraw the live playbook",
      description:
        "Take the live playbook of the project back, with nothing in its place: GET /v1/agent-config then has no playbook. Its shipment stays in the history with the time it ended, and approve_harness_candidate can make it live again. It changes what the live agent reads: call it only after a person said yes. The project agent cannot withdraw.",
      keywords: ["remove playbook", "stop playbook", "take back playbook", "roll back playbook"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        candidateId: uuidParam().describe("The candidate that is live, from get_harness_run."),
      }),
      async execute(ctx, { candidateId }) {
        await requireEnabled(deps, ctx);
        requirePerson(ctx, "withdraw a playbook");
        const withdrawn = await withdrawPlaybook(
          { projectId: ctx.projectId, candidateId },
          deps.ship(),
        );
        if (!withdrawn.ok) throw shipRefusal(withdrawn);
        const { version, shippedAt, endedAt } = withdrawn.shipment;
        return {
          data: {
            candidateId,
            version,
            shippedAt: shippedAt.toISOString(),
            endedAt: endedAt?.toISOString() ?? null,
          },
          hint: "approve_harness_candidate makes a playbook live again.",
        };
      },
    }),
    defineOperation({
      id: "list_harness_runs",
      domain: "improvement",
      title: "List harness runs",
      description:
        "The project's harness runs, newest first: the prompt each one improves, its methods, its status, why it ended, its number of cases and what its models cost. get_harness_run reads one with its results.",
      keywords: ["harness", "optimizer", "gepa", "ace"],
      scope: "project",
      mutates: false,
      apiKeyScope: "evals:read",
      params: z.object({ ...projectScoped, limit: limitParam }),
      async execute(ctx, { limit }) {
        await requireEnabled(deps, ctx);
        const tracker = new TruncationTracker();
        const rows = await listHarnessRuns(ctx.projectId, limit + 1, deps.db());
        const runs = tracker.take(capRows(rows, limit)).map(runView);
        return {
          data: { count: runs.length, runs },
          truncated: tracker.value,
          hint: runs.length === 0 ? "start_harness_run starts one." : "get_harness_run reads one.",
        };
      },
    }),
    defineOperation({
      id: "get_harness_run",
      domain: "improvement",
      title: "Get a harness run",
      description:
        "One harness run: the candidates (the new prompt beside the old one, the lessons of the playbook), each arm (baseline, prompt, playbook, both) with pass rate, interval, cost, latency and the changed cases, and the share of the gain of the prompt and of the playbook (it needs all four arms). After a ship, live compares the predicted pass rate with the live scorers: better, worse or not_enough_data.",
      keywords: [
        "harness results",
        "live result",
        "arms",
        "contribution",
        "playbook",
        "prompt candidate",
      ],
      scope: "project",
      mutates: false,
      apiKeyScope: "evals:read",
      params: z.object({
        ...projectScoped,
        runId: uuidParam().describe("The run id, from list_harness_runs."),
      }),
      async execute(ctx, { runId }) {
        await requireEnabled(deps, ctx);
        const db = deps.db();
        const run = await getHarnessRun(ctx.projectId, runId, db);
        if (!run) throw notFound("harness run");
        const candidates = await candidatesOf(run.id, db);
        const [ships, rows, readable] = await Promise.all([
          shipStatesOf(run, candidates, db),
          armResultsOf(run.id, db),
          mayReadContent(ctx, deps),
        ]);
        const texts = readable ? await candidateTexts(candidates, db) : new Map<string, string>();
        const arms = rows.toSorted((a, b) => ARM_ORDER.indexOf(a.arm) - ARM_ORDER.indexOf(b.arm));
        const shipments = [...ships.values()].flatMap(({ history }) => history);
        const live = await loadLiveTrack(run, shipments, rows, deps.track());
        const contribution = contributionOf(arms, run.seed);
        return {
          data: {
            run: {
              ...runView(run),
              progress: run.methods.map((method) => ({
                method,
                phase: run.progress[method]?.phase ?? "waiting",
                steps: run.progress[method]?.steps ?? 0,
                message: run.progress[method]?.message ?? null,
              })),
            },
            ...(readable ? { baseText: run.baseText || null } : { contentWithheld: true }),
            candidates: candidates.map((one) =>
              candidateView(one, texts, readable, ships.get(one.id)),
            ),
            arms: arms.map((row) => armView(row, arms)),
            contribution: contribution && {
              cases: contribution.cases,
              prompt: shareView(contribution.prompt),
              playbook: shareView(contribution.playbook),
            },
            live: live === "unavailable" ? { unavailable: true } : live && liveTrackView(live),
          },
          hint: hintOf(run, readable),
        };
      },
    }),
  ];
}

async function requireEnabled({ enabled }: HarnessOperationDeps, ctx: OperationContext) {
  if (await enabled(ctx.projectId)) return;
  throw new McpOperationError("forbidden", "Harness is not on for this project (harness).", {
    reason: "harness_off",
  });
}

function requirePerson({ auth }: OperationContext, what: string): void {
  if (auth.kind !== "project-agent") return;
  throw new McpOperationError("forbidden", `A person must ${what}.`, { reason: "needs_person" });
}

function refusal({
  code,
  message,
}: Extract<Awaited<ReturnType<typeof startHarnessRun>>, { ok: false }>): McpOperationError {
  if (code === "not_found") return notFound("prompt");
  const kind =
    code === "off" ? "forbidden" : code === "already_running" ? "conflict" : "invalid_params";
  return new McpOperationError(kind, message, { reason: code });
}

function shipRefusal({ code, message }: Extract<ShipResult, { ok: false }>): McpOperationError {
  if (code === "not_found") return notFound("harness candidate");
  return new McpOperationError(code === "off" ? "forbidden" : "conflict", message, {
    reason: code,
  });
}

function runView(run: HarnessRunRow) {
  const { split } = run;
  return {
    id: run.id,
    status: run.status,
    outcome: run.outcomeCode,
    outcomeMessage: run.outcomeMessage,
    prompt: run.promptId
      ? { id: run.promptId, name: run.promptName, baseVersion: run.baseVersion }
      : null,
    methods: run.methods,
    evaluator: run.evaluator,
    evalId: run.evalId,
    notes: run.notes,
    cases: split && {
      train: split.train.length,
      validation: split.validation.length,
      test: split.test.length,
    },
    splitFrom: run.splitFrom,
    spendUsd: round(run.spendUsd),
    startedBy: run.startedBy,
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}

function candidateView(
  { id, method, kind, promptVersionId, playbook, summary }: HarnessCandidateRow,
  texts: ReadonlyMap<string, string>,
  readable: boolean,
  ship: ShipState | undefined,
) {
  return {
    id,
    method,
    kind,
    promptVersionId,
    lessons: playbook?.items.length ?? null,
    ship: ship && {
      state: ship.state,
      version: ship.shipment?.version ?? null,
      shippedAt: ship.shipment?.shippedAt.toISOString() ?? null,
      endedAt: ship.shipment?.endedAt?.toISOString() ?? null,
      canShip: ship.canShip,
      reason: ship.reason,
    },
    ...(readable
      ? {
          summary,
          text: promptVersionId ? (texts.get(promptVersionId) ?? null) : null,
          playbook: playbook?.items ?? null,
          playbookMarkdown: playbookSection(playbook),
        }
      : {}),
  };
}

function armView(row: HarnessArmResultRow, arms: readonly HarnessArmResultRow[]) {
  const { passed, failed } = row;
  const interval =
    passed === null || failed === null ? null : wilsonInterval(passed, passed + failed);
  return {
    arm: row.arm,
    status: row.status,
    message: row.message,
    evaluator: row.evaluator,
    cases: row.cases,
    passed,
    failed,
    invalid: row.invalid,
    passRate: round(row.passRate),
    interval: interval && { low: round(interval.low), high: round(interval.high) },
    costUsd: round(row.costUsd, 6),
    latencyMs: round(row.latencyMs, 0),
    standIn: row.standIn,
    // The turns that changed against the baseline.
    changed: row.arm === "baseline" ? null : changedCases(arms, row.arm),
  };
}

/** A shipped candidate: what the eval predicted and what the live scorers show. */
function liveTrackView(track: LiveTrack) {
  const sides = ({ before, after }: Sides) => ({
    before: { ...before, passRate: round(before.passRate) },
    after: { ...after, passRate: round(after.passRate) },
  });
  return {
    arm: track.arm,
    shippedAt: track.shippedAt.toISOString(),
    verdict: track.verdict,
    message: track.message,
    runsAfterShip: track.runs,
    predicted: { before: round(track.predicted.before), after: round(track.predicted.after) },
    measured: track.measured && sides(track.measured),
    scorers: track.scorers.map((one) => ({ id: one.id, name: one.name, ...sides(one) })),
  };
}

function shareView({ share, low, high }: Share) {
  return { share: round(share), low: round(low), high: round(high) };
}

function hintOf(run: HarnessRunRow, readable: boolean): string {
  const withheld = readable ? "" : ` ${CONTENT_WITHHELD_HINT}`;
  if (!run.finishedAt) return `The run goes on. Read it again later.${withheld}`;
  if (run.outcomeCode === "unreliable") {
    return `The scores of this run are not reliable: name no winner from them.${withheld}`;
  }
  return `An interval or a share that includes no change proves nothing. get_turn reads a case that got worse.${withheld}`;
}
