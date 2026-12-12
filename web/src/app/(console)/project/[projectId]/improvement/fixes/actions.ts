"use server";

import { revalidatePath } from "next/cache";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { reportServerException, trackServerEvent } from "@/lib/platform/telemetry";
import { dismissCraftProposal } from "@/lib/synthesis/tool-crafter/queries";
import {
  type ArchiveResult,
  archiveEventName,
  archiveEventProperties,
  type FixRef,
  type IssueRef,
  setFixArchived,
  setIssueArchived,
  setIssuesArchived,
} from "@/lib/views/fixes/archive";
import { sessionFixesEnabled } from "@/lib/views/fixes/gate";
import { type MarkFixShippedResult, markFixShipped } from "@/lib/views/fixes/mark-shipped";
import { issueArchiveEnabled } from "@/lib/views/health/session-issues/gate";
import {
  decideSessionIssues,
  reopenSessionIssues,
  type SessionFixDecision,
} from "@/lib/views/health/session-issues/stored";

/**
 * Dismiss a drafted change on Fixes. Any member of the project may: it changes
 * what the team's list shows, and the next analysis keeps the same change from
 * being drafted again (`finishCraftRun`). The project is re-resolved here; the
 * client posts only the project and draft ids. Owned (ADR-0004): the project
 * comes from the console scope.
 */

const logger = getLogger("fixes/actions");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DismissDraftResult = { ok: true } | { ok: false; message: string };

const DENIED: DismissDraftResult = { ok: false, message: "This fix can't be dismissed here." };

export async function dismissDraftedFixAction(
  projectId: string,
  proposalId: string,
): Promise<DismissDraftResult> {
  if (
    typeof projectId !== "string" ||
    typeof proposalId !== "string" ||
    !UUID.test(proposalId) ||
    !isDbConfigured()
  )
    return DENIED;
  const scope = await findProjectScope(projectId);
  if (!scope) return DENIED;
  try {
    const dismissed = await dismissCraftProposal(scope.project.id, proposalId, new Date());
    if (!dismissed)
      return {
        ok: false,
        message: "This fix was already dismissed or replaced by a newer reading.",
      };
    await trackServerEvent(
      "tool_craft_proposal_dismissed",
      {
        externalId: scope.user.externalId,
        orgId: scope.organization.id,
        projectId: scope.project.id,
      },
      { object_action: "tool_craft_proposal_dismissed", proposal_id: proposalId, surface: "fixes" },
    );
    revalidatePath(`/project/${scope.project.id}/improvement/fixes`);
    revalidatePath(`/project/${scope.project.id}/health/tasks`);
    return { ok: true };
  } catch (err) {
    logger.error(
      { err, project_id: scope.project.id, proposal_id: proposalId },
      "drafted fix dismissal failed",
    );
    reportServerException(err, scope.user.externalId, {
      project_id: scope.project.id,
      operation: "tool_craft_proposal_dismiss",
    });
    return { ok: false, message: "Couldn't dismiss the fix. Try again in a moment." };
  }
}

/**
 * Mark a fix as shipped from its panel (the version and optional notes come
 * from the dialog). Membership, the fix and the limits are checked in
 * `markFixShipped`, which records the shipment as `mark_fix_shipped` does.
 */
export async function markFixShippedAction(
  projectId: string,
  fixId: string,
  version: string,
  notes: string,
): Promise<MarkFixShippedResult> {
  return markFixShipped({ projectId, fixId, version, notes });
}

/** Stored session issues one fix can stand for, at most. */
const MAX_SESSION_ISSUES = 20;

const validIssueIds = (issueIds: unknown): issueIds is string[] =>
  Array.isArray(issueIds) &&
  issueIds.length > 0 &&
  issueIds.length <= MAX_SESSION_ISSUES &&
  issueIds.every((id) => typeof id === "string" && UUID.test(id));

/**
 * Decide a session issue's fix on Fixes: dismiss it, or mark its change as made. Any member of
 * the project may, as with a drafted change. The decision is written to the stored issues the
 * fix stands for (its fix archived, or `fixed`), which later readings keep. The project is re-resolved
 * here; the client posts only the project, the stored issue ids and the decision. Refused
 * unless the session fixes are on for the project's organization (`provenFixes` with
 * `healthSessionIssues`).
 */
export async function decideSessionIssueFixAction(
  projectId: string,
  issueIds: string[],
  decision: SessionFixDecision,
): Promise<DismissDraftResult> {
  const denied: DismissDraftResult = {
    ok: false,
    message:
      decision === "applied"
        ? "This fix can't be marked as applied here."
        : "This fix can't be dismissed here.",
  };
  if (typeof projectId !== "string" || !validIssueIds(issueIds)) return denied;
  if ((decision !== "dismissed" && decision !== "applied") || !isDbConfigured()) return denied;
  const scope = await findProjectScope(projectId);
  if (!scope || !(await sessionFixesEnabled(scope.organization))) return denied;
  try {
    const changed = await decideSessionIssues(scope.project.id, issueIds, decision, new Date());
    if (changed === 0)
      return {
        ok: false,
        message: "This fix was already decided, or its issue is no longer open.",
      };
    const event =
      decision === "applied" ? "session_issue_fix_applied" : "session_issue_fix_dismissed";
    await trackServerEvent(
      event,
      {
        externalId: scope.user.externalId,
        orgId: scope.organization.id,
        projectId: scope.project.id,
      },
      {
        object_action: event,
        session_issue_id: issueIds[0] ?? "",
        session_issues: changed,
        surface: "fixes",
      },
    );
    revalidatePath(`/project/${scope.project.id}/improvement/fixes`);
    return { ok: true };
  } catch (err) {
    logger.error(
      { err, project_id: scope.project.id, session_issue_id: issueIds[0], decision },
      "session issue fix decision failed",
    );
    reportServerException(err, scope.user.externalId, {
      project_id: scope.project.id,
      operation: "session_issue_fix_decide",
    });
    return {
      ok: false,
      message:
        decision === "applied"
          ? "Couldn't mark the fix as applied. Try again in a moment."
          : "Couldn't dismiss the fix. Try again in a moment.",
    };
  }
}

/**
 * Reopen a session issue's fix that was marked applied (the change was not made after all, or
 * did not hold): its stored issues are open again and their measurement is dropped. Any member
 * of the project may, as with marking it applied; refused unless the session fixes are on.
 */
export async function reopenSessionIssueFixAction(
  projectId: string,
  issueIds: string[],
): Promise<DismissDraftResult> {
  const denied: DismissDraftResult = { ok: false, message: "This fix can't be reopened here." };
  if (typeof projectId !== "string" || !validIssueIds(issueIds) || !isDbConfigured()) return denied;
  const scope = await findProjectScope(projectId);
  if (!scope || !(await sessionFixesEnabled(scope.organization))) return denied;
  try {
    const changed = await reopenSessionIssues(scope.project.id, issueIds, new Date());
    if (changed === 0) return { ok: false, message: "This fix is already open." };
    await trackServerEvent(
      "session_issue_fix_reopened",
      {
        externalId: scope.user.externalId,
        orgId: scope.organization.id,
        projectId: scope.project.id,
      },
      {
        object_action: "session_issue_fix_reopened",
        session_issue_id: issueIds[0] ?? "",
        session_issues: changed,
        surface: "fixes",
      },
    );
    revalidatePath(`/project/${scope.project.id}/improvement/fixes`);
    return { ok: true };
  } catch (err) {
    logger.error(
      { err, project_id: scope.project.id, session_issue_id: issueIds[0] },
      "session issue fix reopen failed",
    );
    reportServerException(err, scope.user.externalId, {
      project_id: scope.project.id,
      operation: "session_issue_fix_reopen",
    });
    return { ok: false, message: "Couldn't reopen the fix. Try again in a moment." };
  }
}

export type ArchiveActionResult = { ok: true } | { ok: false; message: string };

/**
 * Archive an issue or a fix, or put it back (`issueArchive`): a session issue, an Agent health
 * issue, a session issue's fix, a drafted fix or a rewrite. Any member of the project may, as
 * with "Dismiss": it changes what the team's lists show, and the object is kept. The project is
 * re-resolved here; the client posts only the project, the object's ids and the direction.
 * Refused with the switch off for the project's organization.
 */
async function archiveAction(
  projectId: string,
  object: "issue" | "fix",
  ref: IssueRef | FixRef | readonly IssueRef[],
  archived: boolean,
): Promise<ArchiveActionResult> {
  const denied: ArchiveActionResult = {
    ok: false,
    message: archived
      ? `This ${object} can't be archived here.`
      : `This ${object} can't be unarchived here.`,
  };
  if (typeof projectId !== "string" || typeof archived !== "boolean" || !isDbConfigured())
    return denied;
  if (!ref || typeof ref !== "object") return denied;
  // The kind the event and the log name: a row of several issues names its first.
  const kind = Array.isArray(ref)
    ? ((ref as readonly IssueRef[])[0]?.kind ?? "session_issue")
    : (ref as IssueRef | FixRef).kind;
  const scope = await findProjectScope(projectId);
  if (!scope) return denied;
  try {
    const input = {
      projectId: scope.project.id,
      enabled: await issueArchiveEnabled(scope.organization),
      archived,
      by: scope.user.externalId,
    };
    const result: ArchiveResult = Array.isArray(ref)
      ? await setIssuesArchived({ ...input, refs: ref })
      : object === "issue"
        ? await setIssueArchived({ ...input, ref: ref as IssueRef })
        : await setFixArchived({ ...input, ref: ref as FixRef });
    if (!result.ok)
      return result.reason === "forbidden" ? denied : { ok: false, message: result.message };
    const event = archiveEventName(object, archived);
    await trackServerEvent(
      event,
      {
        externalId: scope.user.externalId,
        orgId: scope.organization.id,
        projectId: scope.project.id,
      },
      archiveEventProperties(event, kind, result.changed, "console"),
    );
    revalidatePath(`/project/${scope.project.id}/improvement/fixes`);
    revalidatePath(`/project/${scope.project.id}/health`, "layout");
    return { ok: true };
  } catch (err) {
    logger.error(
      { err, project_id: scope.project.id, object_kind: kind, archived },
      "archive change failed",
    );
    reportServerException(err, scope.user.externalId, {
      project_id: scope.project.id,
      operation: archived ? `${object}_archive` : `${object}_restore`,
    });
    return {
      ok: false,
      message: archived
        ? `Couldn't archive the ${object}. Try again in a moment.`
        : `Couldn't unarchive the ${object}. Try again in a moment.`,
    };
  }
}

/** Archive an issue (`archived: true`) or put it back (`false`). */
export async function setIssueArchivedAction(
  projectId: string,
  ref: IssueRef,
  archived: boolean,
): Promise<ArchiveActionResult> {
  return archiveAction(projectId, "issue", ref, archived);
}

/**
 * Archive the issues of one row together (`archived: true`), or put them back: all of them or
 * none (`setIssuesArchived`).
 */
export async function setIssuesArchivedAction(
  projectId: string,
  refs: readonly IssueRef[],
  archived: boolean,
): Promise<ArchiveActionResult> {
  if (!Array.isArray(refs)) return { ok: false, message: "These issues can't be changed here." };
  return archiveAction(projectId, "issue", refs, archived);
}

/** Archive a fix (`archived: true`) or put it back (`false`). */
export async function setFixArchivedAction(
  projectId: string,
  ref: FixRef,
  archived: boolean,
): Promise<ArchiveActionResult> {
  return archiveAction(projectId, "fix", ref, archived);
}
