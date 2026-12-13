import { getLogger } from "@/lib/platform/logger";
import type {
  SessionIssueMarks,
  SessionIssueRequest,
} from "@/lib/views/health/session-issues/session-marks";
import {
  issueKey,
  JUDGE_MAX_SESSIONS,
  type JudgeCandidate,
  type JudgeSession,
  judgeSteps,
} from "./judge";

const logger = getLogger("issue-judge/sessions");
const DAY_MS = 86_400_000;

/** Up to six of the issue's example sessions, read again and marked; the ones the issue is not in are left out. */
export async function sessionsOf(
  projectId: string,
  candidate: Pick<JudgeCandidate, "row">,
  now: Date,
  allowContent: boolean,
  readSession: (request: SessionIssueRequest) => Promise<SessionIssueMarks>,
): Promise<JudgeSession[]> {
  const window = {
    from: new Date(now.getTime() - (candidate.row.windowDays + 1) * DAY_MS),
    to: now,
  };
  const out: JudgeSession[] = [];
  for (const sessionId of candidate.row.exampleSessionIds.slice(0, JUDGE_MAX_SESSIONS)) {
    let marks: SessionIssueMarks;
    try {
      marks = await readSession({
        projectId,
        sessionId,
        issueId: issueKey(candidate.row.kind, candidate.row.subjectKey),
        window,
        days: candidate.row.windowDays,
        now,
      });
    } catch (err) {
      logger.warn({ err, project_id: projectId }, "session issue judge session unreadable");
      continue;
    }
    if (marks.state !== "found") continue;
    out.push({
      sessionId,
      steps: judgeSteps(marks.steps, allowContent),
      issueEventIds: marks.eventIds,
    });
  }
  return out;
}
