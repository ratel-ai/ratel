import { and, eq } from "drizzle-orm";
import type { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { PROBLEM_GROUPS, type ProblemGroup } from "@/lib/readings/trace-problems/groups";
import type {
  SessionIssueMarks,
  SessionIssueRequest,
} from "@/lib/views/health/session-issues/session-marks";
import { openInvestigationOf } from "./investigate";
import { citeByEvent, issueSessions, spanAliases } from "./issue-events";
import { checkAnswer, type JudgeAnswer } from "./judge";
import { sessionIssueInvestigations } from "./schema";
import { saveFinding } from "./store";

/**
 * The end of a Project Agent investigation (`record_issue_finding`): the agent's answer, checked
 * as the judge's is (a citation outside the issue's own sessions and events is dropped, and an
 * answer left with none is `unclear`; a step cited by its span id counts as its event), stored with its thread and the agent's group. The cause
 * then waits for the same check on the traces before it shows.
 */

const logger = getLogger("issue-judge/agent-finding");

type Db = ReturnType<typeof getDb>;

/** The answer as the agent sends it: the judge's schema. */
export interface AgentAnswerInput {
  verdict: string;
  problem: string;
  cause: string | null;
  check: string | null;
  fix: { what: string; steps: string[] } | null;
  evidence: Array<{ sessionId: string; eventId: string }>;
}

export type RecordFindingResult =
  | {
      ok: true;
      findingId: string;
      answer: JudgeAnswer;
      /** The agent's group differs from the fixed map's: stored for review, the row stays. */
      disagreement: boolean;
      fixedGroup: string | null;
    }
  | { ok: false; reason: "not_investigation"; message: string };

export interface RecordFindingDeps {
  db: Db;
  now: Date;
  allowContent?: (projectId: string) => Promise<boolean>;
  readSession?: (request: SessionIssueRequest) => Promise<SessionIssueMarks>;
}

const notInvestigation = {
  ok: false,
  reason: "not_investigation",
  message:
    "record_issue_finding is only for the project agent in an open investigation thread, once.",
} as const;

/**
 * Store the agent's finding for the investigation its thread runs. Refused for any thread that
 * is not an open investigation of this project: one finding per investigation.
 */
export async function recordAgentFinding(
  input: { projectId: string; threadId: string; answer: AgentAnswerInput; group: string },
  deps: RecordFindingDeps,
): Promise<RecordFindingResult> {
  const investigation = await openInvestigationOf(input.threadId, deps.db);
  if (!investigation || investigation.projectId !== input.projectId) return notInvestigation;
  const sessions = await issueSessions(investigation, deps);
  // The agent's read tools show a step by its span id: one of the issue's own counts as its event.
  const evidence = citeByEvent(
    input.answer.evidence,
    sessions,
    await spanAliases(input.projectId, sessions, deps.db),
  );
  const checked = checkAnswer(JSON.stringify({ ...input.answer, evidence }), sessions);
  // A `normal` issue is the agent's usual way of working: there is nothing to fix.
  const answer = (checked && checked.verdict === "normal"
    ? { ...checked, fix: null }
    : checked) ?? {
    verdict: "unclear" as const,
    problem: "",
    cause: null,
    check: null,
    fix: null,
    citations: [],
    dropped: input.answer.evidence.length,
  };
  const agentGroup = (PROBLEM_GROUPS as readonly string[]).includes(input.group)
    ? (input.group as ProblemGroup)
    : null;
  // Claim the investigation first: of two calls at once, only one moves it off `open`.
  const [claimed] = await deps.db
    .update(sessionIssueInvestigations)
    .set({ status: "recorded", finishedAt: deps.now })
    .where(
      and(
        eq(sessionIssueInvestigations.id, investigation.id),
        eq(sessionIssueInvestigations.status, "open"),
      ),
    )
    .returning({ id: sessionIssueInvestigations.id });
  if (!claimed) return notInvestigation;
  const findingId = await saveFinding(
    {
      projectId: input.projectId,
      issueKind: investigation.issueKind,
      subjectKey: investigation.subjectKey,
      factsHash: investigation.factsHash,
      answer,
      readSessionIds: sessions.map((session) => session.sessionId),
      model: "project-agent",
      spend: null,
      now: deps.now,
      agent: {
        threadId: input.threadId,
        agentGroup,
        fixedGroup: investigation.fixedGroup,
        signalId: investigation.signalId,
      },
    },
    deps.db,
  ).catch(async (err: unknown) => {
    // Not stored: the investigation is open again, so the agent may call once more.
    await deps.db
      .update(sessionIssueInvestigations)
      .set({ status: "open", finishedAt: null })
      .where(eq(sessionIssueInvestigations.id, investigation.id));
    throw err;
  });
  const disagreement =
    agentGroup !== null &&
    investigation.fixedGroup !== null &&
    agentGroup !== investigation.fixedGroup;
  logger.info(
    {
      project_id: input.projectId,
      issue_kind: investigation.issueKind,
      thread_id: input.threadId,
      verdict: answer.verdict,
      dropped: answer.dropped,
      disagreement,
    },
    "session issue investigation recorded",
  );
  return { ok: true, findingId, answer, disagreement, fixedGroup: investigation.fixedGroup };
}
