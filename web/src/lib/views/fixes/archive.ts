import { getLogger } from "@/lib/platform/logger";
import { PROBLEM_KINDS } from "@/lib/readings/trace-problems/types";
import { setSignalDismissed } from "@/lib/readings/trace-signals/signals/queries";
import { SIGNAL_KINDS } from "@/lib/readings/trace-signals/view";
import { dismissProposal } from "@/lib/synthesis/match-quality/apply";
import { liveApplyDeps } from "@/lib/synthesis/match-quality/apply-deps";
import { restoreDismissedProposal } from "@/lib/synthesis/match-quality/queries";
import { dismissCraftProposal, restoreCraftProposal } from "@/lib/synthesis/tool-crafter/queries";
import { queueFixRequestsReconcile } from "@/lib/views/fix-requests/queue";
import { FOUND_ISSUE_KIND } from "@/lib/views/health/issue-judge/found-rows";
import { MODEL_READ_KIND, readQuestion } from "@/lib/views/health/issue-judge/read-questions";
import { MISSING_ABILITY_KIND } from "@/lib/views/health/missing-abilities/model";
import {
  decideSessionIssues,
  MAX_SUBJECT_KEY,
  restoreSessionIssueFixes,
  setSessionIssueArchivedBySubject,
  setSessionIssuesArchived,
} from "@/lib/views/health/session-issues/stored";

const logger = getLogger("fixes/archive");

/**
 * Archive an issue or a fix, and put it back (`sessionIssues`). One way for every object a person
 * can see no benefit in: a session issue (`trace_session_issues.archived_at`), an Agent health
 * issue (`trace_signals.status = muted`, any kind), a session issue's fix (`fix_archived_at`, what
 * "Dismiss" writes), a drafted fix (`tool_craft_proposals.status = dismissed`) and a rewrite
 * (`match_quality_proposals.status = dismissed`). A tool to build for a missing ability has no row:
 * one is written under its hash (`trace_session_issues`, `missing_ability`) and marks only the fix. An archived object is kept, and no signal run
 * brings it back by itself.
 *
 * The caller resolves the project and its organization's switch; with it off everything here is
 * refused, and "Dismiss" keeps working through its own actions. Shared by the console's server
 * actions and the MCP tools, so both read the same and refuse alike.
 */

export const ISSUE_KINDS = ["session_issue", "health_issue"] as const;
export type ArchiveIssueKind = (typeof ISSUE_KINDS)[number];
export const FIX_KINDS = ["session_fix", "drafted_fix", "rewrite", "ability_fix"] as const;
export type ArchiveFixKind = (typeof FIX_KINDS)[number];

/** An issue: the stored session issues it stands for, a session issue by its kind and subject (the page's id), or one Agent health signal. */
export type IssueRef =
  | { kind: "session_issue"; issueIds: readonly string[] }
  | { kind: "session_issue"; issueKind: string; subjectKey: string }
  | { kind: "health_issue"; signalId: string };

/** A fix: the stored session issues it stands for, or one drafted change or rewrite. */
export type FixRef =
  | { kind: "session_fix"; issueIds: readonly string[] }
  | { kind: "drafted_fix"; proposalId: string }
  | { kind: "rewrite"; proposalId: string }
  | { kind: "ability_fix"; subjectKey: string };

export type ArchiveRefusal = "forbidden" | "invalid" | "unchanged" | "replaced";

export type ArchiveResult =
  | { ok: true; changed: number }
  | { ok: false; reason: ArchiveRefusal; message: string };

export interface ArchiveInput<R> {
  projectId: string;
  /** Whether `sessionIssues` is on for the project's organization. */
  enabled: boolean;
  ref: R;
  /** True archives, false puts back. */
  archived: boolean;
  /** Who did it: the user's external id. */
  by: string;
  now?: Date;
}

export interface ArchiveDeps {
  setSessionIssuesArchived: typeof setSessionIssuesArchived;
  setSessionIssueArchivedBySubject: typeof setSessionIssueArchivedBySubject;
  setSignalDismissed: typeof setSignalDismissed;
  decideSessionIssues: typeof decideSessionIssues;
  restoreSessionIssueFixes: typeof restoreSessionIssueFixes;
  dismissCraftProposal: typeof dismissCraftProposal;
  restoreCraftProposal: typeof restoreCraftProposal;
  dismissRewrite: (projectId: string, proposalId: string) => Promise<boolean>;
  restoreRewrite: typeof restoreDismissedProposal;
}

export const liveArchiveDeps = (): ArchiveDeps => ({
  setSessionIssuesArchived,
  setSessionIssueArchivedBySubject,
  setSignalDismissed,
  decideSessionIssues,
  restoreSessionIssueFixes,
  dismissCraftProposal,
  restoreCraftProposal,
  dismissRewrite: async (projectId, proposalId) =>
    (await dismissProposal(projectId, proposalId, liveApplyDeps())).ok,
  restoreRewrite: restoreDismissedProposal,
});

/** Stored session issues one issue or fix can stand for, at most. */
export const MAX_SESSION_ISSUES = 20;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const validIds = (ids: unknown): ids is string[] =>
  Array.isArray(ids) && ids.length > 0 && ids.length <= MAX_SESSION_ISSUES && ids.every(isId);

export const ARCHIVE_FORBIDDEN_MESSAGE =
  "Archiving is not turned on for this project (sessionIssues).";

const FORBIDDEN: ArchiveResult = {
  ok: false,
  reason: "forbidden",
  message: ARCHIVE_FORBIDDEN_MESSAGE,
};
const INVALID: ArchiveResult = {
  ok: false,
  reason: "invalid",
  message: "That item can't be found.",
};
const unchanged = (archived: boolean, what: "issue" | "fix"): ArchiveResult => ({
  ok: false,
  reason: "unchanged",
  message: archived
    ? `This ${what} is already archived, or can't be archived.`
    : `This ${what} is not archived.`,
});
export const REPLACED_MESSAGE =
  "A newer reading replaced this fix, so it can't be unarchived. The newer fix is on the list.";

/** Archive an issue, or put it back. Refused with the switch off. */
export async function setIssueArchived(
  input: ArchiveInput<IssueRef>,
  deps: ArchiveDeps = liveArchiveDeps(),
): Promise<ArchiveResult> {
  if (!input.enabled) return FORBIDDEN;
  const now = input.now ?? new Date();
  const { ref } = input;
  if (!issueRefValid(ref)) return INVALID;
  if (ref.kind === "session_issue" && "issueKind" in ref) {
    const changed = await deps.setSessionIssueArchivedBySubject(
      input.projectId,
      { kind: ref.issueKind, subjectKey: ref.subjectKey },
      input.archived,
      input.by,
      now,
    );
    return changed ? { ok: true, changed: 1 } : unchanged(input.archived, "issue");
  }
  if (ref.kind === "session_issue") {
    const changed = await deps.setSessionIssuesArchived(
      input.projectId,
      ref.issueIds,
      input.archived,
      input.by,
      now,
    );
    return changed.length > 0
      ? { ok: true, changed: changed.length }
      : unchanged(input.archived, "issue");
  }
  if (ref.kind === "health_issue") {
    const changed = await deps.setSignalDismissed({
      projectId: input.projectId,
      signalId: ref.signalId,
      kinds: SIGNAL_KINDS,
      dismissed: input.archived,
      by: input.by,
      now,
    });
    return changed ? { ok: true, changed: 1 } : unchanged(input.archived, "issue");
  }
  return INVALID;
}

/** Whether an issue's ref names something archiving can find, before anything is written. */
function issueRefValid(ref: IssueRef): boolean {
  if (!ref || typeof ref !== "object") return false;
  if (ref.kind === "session_issue" && "issueKind" in ref) {
    // A rule's kind, a question a model read (`issue-judge/reads.ts`) by its id, or an issue
    // Ratel's agent found (`issue-judge/find.ts`) by its proposal's id.
    const known =
      PROBLEM_KINDS.some((kind) => kind === ref.issueKind) ||
      (ref.issueKind === MODEL_READ_KIND && readQuestion(String(ref.subjectKey)) !== null) ||
      (ref.issueKind === FOUND_ISSUE_KIND && isId(ref.subjectKey));
    return (
      known &&
      typeof ref.subjectKey === "string" &&
      ref.subjectKey.length > 0 &&
      ref.subjectKey.length <= MAX_SUBJECT_KEY
    );
  }
  if (ref.kind === "session_issue") return validIds(ref.issueIds);
  if (ref.kind === "health_issue") return isId(ref.signalId);
  return false;
}

/**
 * Archive the issues of one row together, or put them back: all of them or none. Every ref is
 * checked before anything is written. One already in the asked state is left as it is; a write
 * that fails puts back the ones done before it, then fails. Refused with the switch off.
 */
export async function setIssuesArchived(
  input: Omit<ArchiveInput<IssueRef>, "ref"> & { refs: readonly IssueRef[] },
  deps: ArchiveDeps = liveArchiveDeps(),
): Promise<ArchiveResult> {
  if (!input.enabled) return FORBIDDEN;
  const { refs, ...rest } = input;
  if (
    !Array.isArray(refs) ||
    refs.length === 0 ||
    refs.length > MAX_SESSION_ISSUES ||
    !refs.every(issueRefValid)
  )
    return INVALID;
  const now = input.now ?? new Date();
  const done: IssueRef[] = [];
  const undo = async () => {
    for (const ref of done.reverse())
      await setIssueArchived({ ...rest, now, ref, archived: !input.archived }, deps).catch(
        // The first failure is the one returned; a failed undo is logged and the rest go on.
        (err: unknown) =>
          logger.error(
            { err, project_id: input.projectId, object_kind: ref.kind },
            "archive undo failed",
          ),
      );
  };
  let changed = 0;
  for (const ref of refs) {
    let result: ArchiveResult;
    try {
      result = await setIssueArchived({ ...rest, now, ref }, deps);
    } catch (err) {
      await undo();
      throw err;
    }
    if (result.ok) {
      done.push(ref);
      changed += result.changed;
    } else if (result.reason !== "unchanged") {
      await undo();
      return result;
    }
  }
  return changed > 0 ? { ok: true, changed } : unchanged(input.archived, "issue");
}

/** Archive a fix, or put it back. Refused with the switch off: "Dismiss" archives without it. */
export async function setFixArchived(
  input: ArchiveInput<FixRef>,
  deps: ArchiveDeps = liveArchiveDeps(),
): Promise<ArchiveResult> {
  const result = await changeFixArchived(input, deps);
  // RTL-2302: an archive closes the fix's requests; a restore checks if a person must act.
  if (result.ok) await queueFixRequestsReconcile(input.projectId);
  return result;
}

async function changeFixArchived(
  input: ArchiveInput<FixRef>,
  deps: ArchiveDeps,
): Promise<ArchiveResult> {
  if (!input.enabled) return FORBIDDEN;
  const now = input.now ?? new Date();
  const { ref, archived } = input;
  if (ref.kind === "session_fix") {
    if (!validIds(ref.issueIds)) return INVALID;
    const changed = archived
      ? await deps.decideSessionIssues(input.projectId, ref.issueIds, "dismissed", now)
      : await deps.restoreSessionIssueFixes(input.projectId, ref.issueIds, now);
    return changed > 0 ? { ok: true, changed } : unchanged(archived, "fix");
  }
  if (ref.kind === "ability_fix") {
    if (typeof ref.subjectKey !== "string" || !/^[0-9a-f]{16}$/.test(ref.subjectKey))
      return INVALID;
    const done = await deps.setSessionIssueArchivedBySubject(
      input.projectId,
      { kind: MISSING_ABILITY_KIND, subjectKey: ref.subjectKey },
      archived,
      input.by,
      now,
    );
    return done ? { ok: true, changed: 1 } : unchanged(archived, "fix");
  }
  if (ref.kind === "drafted_fix" || ref.kind === "rewrite") {
    if (!isId(ref.proposalId)) return INVALID;
    if (archived) {
      const done =
        ref.kind === "drafted_fix"
          ? await deps.dismissCraftProposal(input.projectId, ref.proposalId, now)
          : await deps.dismissRewrite(input.projectId, ref.proposalId);
      return done ? { ok: true, changed: 1 } : unchanged(true, "fix");
    }
    const outcome =
      ref.kind === "drafted_fix"
        ? await deps.restoreCraftProposal(input.projectId, ref.proposalId, now)
        : await deps.restoreRewrite(input.projectId, ref.proposalId, undefined, now);
    if (outcome.ok) return { ok: true, changed: 1 };
    return outcome.reason === "replaced"
      ? { ok: false, reason: "replaced", message: REPLACED_MESSAGE }
      : unchanged(false, "fix");
  }
  return INVALID;
}

export type ArchiveEventName =
  | "issue_archived"
  | "issue_restored"
  | "fix_archived"
  | "fix_restored";

/** The event an archive or a put back emits. */
export function archiveEventName(object: "issue" | "fix", archived: boolean): ArchiveEventName {
  return `${object}_${archived ? "archived" : "restored"}`;
}

/**
 * What the event carries besides the project (in its context): the action, the object's kind,
 * how many rows it changed and where it was done. Never an id's text, a title or a reason.
 */
export function archiveEventProperties(
  event: ArchiveEventName,
  kind: ArchiveIssueKind | ArchiveFixKind,
  changed: number,
  surface: "console" | "mcp",
): Record<string, string | number> {
  return { object_action: event, object_kind: kind, changed, surface };
}
