import { z } from "zod";
import { McpOperationError, notFound } from "@/lib/mcp/errors";
import { projectScoped } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { getDb } from "@/lib/platform/db/client";
import { getOrganizationByProjectId, type Organization } from "@/lib/platform/organizations";
import { PROBLEM_GROUPS } from "@/lib/readings/trace-problems/groups";
import { recordAgentFinding } from "@/lib/views/health/issue-judge/agent-finding";
import { PROPOSE_MAX, proposeIssue } from "@/lib/views/health/issue-judge/find";
import {
  SESSION_ISSUE_AGENT_FLAG,
  sessionIssueAgentEnabled,
} from "@/lib/views/health/issue-judge/gate";
import { enqueueCauseCheck } from "@/lib/views/health/issue-judge/job";
import { JUDGE_VERDICTS } from "@/lib/views/health/issue-judge/judge";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import { credentialMayReadContent } from "./content-access";

/**
 * `record_issue_finding` (`sessionIssueModel`): how Ratel's Project Agent ends an investigation of
 * a stored issue. Only the Project Agent's own identity, in the run of an open investigation
 * thread, may call it, once; every other caller is refused as forbidden. The answer is the issue
 * judge's schema plus the group the agent names; code drops a citation outside the issue, stores
 * the finding with its thread, and queues the cause check on the traces. Not `mutates`: it writes
 * only the agent's own investigation record, as a card tool does, and changes no data of the
 * project; a mutating tool would wait for a person's consent the agent's own work never gets.
 */

export interface IssueFindingOperationDeps {
  getOrganization: (projectId: string) => Promise<Organization | null>;
  enabled: (organization: Organization) => Promise<boolean>;
  record: typeof recordAgentFinding;
  enqueueCheck: (projectId: string) => Promise<unknown>;
  propose: typeof proposeIssue;
  /** Whether the project allows content: proposals are only for those that do. */
  allowContent: (projectId: string) => Promise<boolean>;
  db: () => ReturnType<typeof getDb>;
  now: () => Date;
}

export const defaultIssueFindingDeps: IssueFindingOperationDeps = {
  getOrganization: (projectId) => getOrganizationByProjectId(projectId),
  enabled: (organization) => sessionIssueAgentEnabled(organization),
  record: recordAgentFinding,
  enqueueCheck: (projectId) => enqueueCauseCheck(projectId),
  propose: proposeIssue,
  allowContent: (projectId) => contentOptIn(projectId, getDb()),
  db: () => getDb(),
  now: () => new Date(),
};

function refused(message: string): McpOperationError {
  return new McpOperationError("forbidden", message, { reason: "not_investigation" });
}

const evidence = z.object({
  sessionId: z.string().min(1).max(200),
  eventId: z.string().min(1).max(200),
});

export function issueFindingOperations(
  deps: IssueFindingOperationDeps = defaultIssueFindingDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "record_issue_finding",
      // Not the writes domain: it changes no data of the project (see above).
      domain: "observability",
      title: "Record an issue investigation's finding",
      description:
        "Only for Ratel's project agent, in an issue investigation thread: ends the investigation with its finding, once. verdict (real, normal or unclear), problem, cause, check (a yes or no question true in a session where the cause holds), fix, evidence ({ sessionId, eventId } of the issue's own steps) and group. The cause is checked on other sessions before it shows.",
      keywords: ["investigation", "issue finding", "root cause", "session issue"],
      scope: "project",
      mutates: false,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        threadId: z
          .string()
          .uuid()
          .optional()
          .describe("The investigation thread; the thread of this run when omitted."),
        verdict: z.enum(JUDGE_VERDICTS as unknown as [string, ...string[]]),
        problem: z.string().max(1_000).describe("The problem, in at most 25 words."),
        cause: z
          .string()
          .max(1_000)
          .nullable()
          .describe("The cause, in at most 30 words; null when the traces do not show one."),
        check: z
          .string()
          .max(1_000)
          .nullable()
          .describe("One yes or no question about a single session, yes when the cause holds."),
        fix: z
          .object({
            what: z.string().max(1_000),
            steps: z.array(z.string().max(500)).max(10),
          })
          .nullable()
          .describe("What to change and at most 3 steps; null when you cannot name one."),
        evidence: z.array(evidence).max(50).describe("The issue's own steps that show it."),
        group: z
          .enum(PROBLEM_GROUPS)
          .describe("The one group the issue belongs to, by what goes wrong."),
      }),
      async execute(ctx, params) {
        const auth = ctx.auth;
        if (auth.kind !== "project-agent" || !auth.threadId)
          throw refused("record_issue_finding is only for the project agent's investigations.");
        if (params.threadId && params.threadId !== auth.threadId)
          throw refused("record_issue_finding records for this run's own thread only.");
        const organization = await deps.getOrganization(ctx.projectId);
        if (!organization) throw notFound("project");
        if (!(await deps.enabled(organization)))
          throw new McpOperationError(
            "forbidden",
            `Agent investigations are not on for this project (${SESSION_ISSUE_AGENT_FLAG}).`,
            { reason: "session_issue_agent_off" },
          );
        const recorded = await deps.record(
          {
            projectId: ctx.projectId,
            threadId: auth.threadId,
            answer: {
              verdict: params.verdict,
              problem: params.problem,
              cause: params.cause,
              check: params.check,
              fix: params.fix,
              evidence: params.evidence,
            },
            group: params.group,
          },
          { db: deps.db(), now: deps.now() },
        );
        if (!recorded.ok) throw refused(recorded.message);
        const { answer } = recorded;
        if (answer.verdict === "real" && answer.cause && answer.check)
          await deps.enqueueCheck(ctx.projectId);
        return {
          data: {
            verdict: answer.verdict,
            cited: answer.citations.length,
            dropped: answer.dropped,
            group: params.group,
            fixedGroup: recorded.fixedGroup,
            disagreement: recorded.disagreement,
          },
          hint:
            answer.verdict === "unclear" && answer.dropped > 0
              ? "Recorded as unclear: no citation named the issue's own sessions and steps."
              : "Recorded. The cause is checked on other sessions before it shows. Your work on this issue is done.",
        };
      },
    }),
    defineOperation({
      id: "propose_session_issue",
      // Not the writes domain: it changes no data of the project (see record_issue_finding).
      domain: "observability",
      title: "Propose a new session issue",
      description: `Only for Ratel's project agent, in a sweep thread, at most ${PROPOSE_MAX} times: proposes an issue the rules miss, with a title, one problem sentence, one yes or no question true in a run that has it, its example sessions and its group. Code asks the question over many runs; only one true in at least 5 sessions and 5% of the runs asked is listed.`,
      keywords: ["propose issue", "new issue", "sweep", "session issue"],
      scope: "project",
      mutates: false,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        title: z.string().trim().min(1).max(120).describe("Three to six plain words."),
        problem: z.string().trim().min(1).max(400).describe("One sentence: what goes wrong."),
        question: z
          .string()
          .trim()
          .min(5)
          .max(400)
          .describe("One yes or no question about a single run, yes in a run that has the issue."),
        exampleSessions: z
          .array(z.string().min(1).max(200))
          .min(1)
          .max(10)
          .describe("The runs (session ids) you read that have it."),
        group: z.enum(PROBLEM_GROUPS).describe("The one group it belongs to."),
      }),
      async execute(ctx, params) {
        const auth = ctx.auth;
        if (auth.kind !== "project-agent" || !auth.threadId)
          throw new McpOperationError(
            "forbidden",
            "propose_session_issue is only for the project agent's sweeps.",
            { reason: "not_sweep" },
          );
        const organization = await deps.getOrganization(ctx.projectId);
        if (!organization) throw notFound("project");
        // The credential rule first (RC-585), then the project's content opt-in.
        if (
          !(await deps.enabled(organization)) ||
          !credentialMayReadContent(ctx.auth) ||
          !(await deps.allowContent(ctx.projectId))
        )
          throw new McpOperationError(
            "forbidden",
            `Agent sweeps are not on for this project (${SESSION_ISSUE_AGENT_FLAG}, and content allowed).`,
            { reason: "session_issue_agent_off" },
          );
        const proposed = await deps.propose(
          {
            projectId: ctx.projectId,
            threadId: auth.threadId,
            title: params.title,
            problem: params.problem,
            question: params.question,
            group: params.group,
            exampleSessionIds: params.exampleSessions,
          },
          { db: deps.db(), now: deps.now() },
        );
        if (!proposed.ok)
          throw new McpOperationError(
            proposed.reason === "not_sweep" ? "forbidden" : "conflict",
            proposed.message,
            { reason: proposed.reason },
          );
        if (proposed.status === "pending") await deps.enqueueCheck(ctx.projectId);
        return { data: { id: proposed.id, status: proposed.status }, hint: proposed.message };
      },
    }),
  ];
}
