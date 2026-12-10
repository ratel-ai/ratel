import { and, eq, sql } from "drizzle-orm";
import type { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { traceSessionIssues } from "@/lib/readings/session-issues/schema";
import { PROBLEM_GROUPS, type ProblemGroup } from "@/lib/readings/trace-problems/groups";
import { traceSignals } from "@/lib/readings/trace-signals/schema";
import {
  loadSessionIssue,
  type SessionIssueMarks,
  type SessionIssueRequest,
} from "@/lib/views/health/session-issues/session-marks";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import { AGENT_FOUND_KIND, foundIssueSessions } from "./find";
import { openInvestigationOf, sessionsOfEvents, signalEventIds } from "./investigate";
import { checkAnswer, JUDGE_MAX_SESSIONS, type JudgeAnswer, type JudgeSession } from "./judge";
import { sessionIssueInvestigations } from "./schema";
import { sessionsOf } from "./sessions";
import { saveFinding } from "./store";

/**
 * The end of a Project Agent investigation (`record_issue_finding`): the agent's answer, checked
 * as the judge's is (a citation outside the issue's own sessions and events is dropped, and an
 * answer left with none is `unclear`), stored with its thread and the agent's group. The cause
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

/** The sessions an answer may cite: an Agent health issue's from its evidence, a session issue's read again. */
async function citableSessions(
  investigation: typeof sessionIssueInvestigations.$inferSelect,
  deps: RecordFindingDeps,
): Promise<JudgeSession[]> {
  const { db } = deps;
  const projectId = investigation.projectId;
  if (investigation.signalId) {
    const [signal] = await db
      .select({ evidence: traceSignals.evidence })
      .from(traceSignals)
      .where(
        and(eq(traceSignals.projectId, projectId), eq(traceSignals.id, investigation.signalId)),
      )
      .limit(1);
    if (!signal) return [];
    const eventIds = signalEventIds(signal);
    const sessionOf = await sessionsOfEvents(projectId, eventIds, db);
    const bySession = new Map<string, string[]>();
    for (const eventId of eventIds) {
      const sessionId = sessionOf.get(eventId);
      if (!sessionId) continue;
      bySession.set(sessionId, [...(bySession.get(sessionId) ?? []), eventId]);
    }
    return [...bySession]
      .slice(0, JUDGE_MAX_SESSIONS)
      .map(([sessionId, issueEventIds]) => ({ sessionId, steps: [], issueEventIds }));
  }
  if (investigation.issueKind === AGENT_FOUND_KIND) {
    // An issue the agent found: any step of the runs its question was true of may be cited.
    const sessions = (await foundIssueSessions(projectId, investigation.subjectKey, db)) ?? [];
    const named = sessions.slice(0, JUDGE_MAX_SESSIONS);
    if (!named.length) return [];
    const events = await db.execute<{ id: string; session_id: string }>(sql`
      select id::text as id, session_id from trace_events
       where project_id = ${projectId}
         and session_id in (${sql.join(
           named.map((id) => sql`${id}`),
           sql`, `,
         )})`);
    return named.map((sessionId) => ({
      sessionId,
      steps: [],
      issueEventIds: events.rows.filter((row) => row.session_id === sessionId).map((row) => row.id),
    }));
  }
  const [row] = await db
    .select()
    .from(traceSessionIssues)
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        eq(traceSessionIssues.kind, investigation.issueKind),
        eq(traceSessionIssues.subjectKey, investigation.subjectKey),
      ),
    )
    .limit(1);
  if (!row) return [];
  const allowContent = await (deps.allowContent ?? ((id) => contentOptIn(id, db)))(projectId);
  return sessionsOf(
    projectId,
    { row },
    deps.now,
    allowContent,
    deps.readSession ?? ((request) => loadSessionIssue(request, db)),
  );
}

/**
 * Store the agent's finding for the investigation its thread runs. Refused for any thread that
 * is not an open investigation of this project: one finding per investigation.
 */
export async function recordAgentFinding(
  input: { projectId: string; threadId: string; answer: AgentAnswerInput; group: string },
  deps: RecordFindingDeps,
): Promise<RecordFindingResult> {
  const investigation = await openInvestigationOf(input.threadId, deps.db);
  if (!investigation || investigation.projectId !== input.projectId)
    return {
      ok: false,
      reason: "not_investigation",
      message:
        "record_issue_finding is only for the project agent in an open investigation thread, once.",
    };
  const sessions = await citableSessions(investigation, deps);
  const answer = checkAnswer(JSON.stringify(input.answer), sessions) ?? {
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
  );
  await deps.db
    .update(sessionIssueInvestigations)
    .set({ status: "recorded", finishedAt: deps.now })
    .where(eq(sessionIssueInvestigations.id, investigation.id));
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
