import { z } from "zod";
import { invalidParams, McpOperationError, notFound } from "@/lib/mcp/errors";
import { projectScoped } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { getOrganizationByProjectId, type Organization } from "@/lib/platform/organizations";
import { trackServerEvent } from "@/lib/platform/telemetry";
import {
  type ArchiveResult,
  archiveEventName,
  archiveEventProperties,
  type FixRef,
  type IssueRef,
  setFixArchived,
  setIssueArchived,
} from "@/lib/views/fixes/archive";
import { findFix } from "@/lib/views/fixes/select";
import type { FixesModel } from "@/lib/views/fixes/types";
import { ISSUE_ARCHIVE_FLAG, issueArchiveEnabled } from "@/lib/views/health/session-issues/gate";
import { mcpActor, mcpEventContext } from "./health";
import { loadProjectFixes } from "./loop/read";

/**
 * Archive and put back over MCP (`sessionIssues`): what a person does with "Archive" and "Put back"
 * on the issue list and on Fixes. Both tools go through the same writes as the console
 * (`lib/views/fixes/archive.ts`), and refuse with "forbidden", naming the flag, while it is off.
 * `get_session_issues` and `list_fixes` list the archived items with `includeArchived`.
 */

export interface ArchiveOperationDeps {
  getOrganization: (projectId: string) => Promise<Organization | null>;
  issueArchiveEnabled: (organization: Organization) => Promise<boolean>;
  setIssueArchived: typeof setIssueArchived;
  setFixArchived: typeof setFixArchived;
  /** The open fixes, to find what an archived fix stands for. */
  loadProjectFixes: (projectId: string, fixId?: string) => Promise<FixesModel | null>;
  trackServerEvent: typeof trackServerEvent;
  now: () => Date;
}

export const defaultArchiveDeps: ArchiveOperationDeps = {
  getOrganization: (projectId) => getOrganizationByProjectId(projectId),
  issueArchiveEnabled: (organization) => issueArchiveEnabled(organization),
  setIssueArchived: (input) => setIssueArchived(input),
  setFixArchived: (input) => setFixArchived(input),
  loadProjectFixes,
  trackServerEvent,
  now: () => new Date(),
};

/** The refusal with the switch off, as other gated tools say it. */
export function archiveOff(): McpOperationError {
  return new McpOperationError(
    "forbidden",
    `Archiving is not on for this project (${ISSUE_ARCHIVE_FLAG}).`,
    { reason: "issue_archive_off" },
  );
}

async function requireArchive(deps: ArchiveOperationDeps, projectId: string): Promise<void> {
  const organization = await deps.getOrganization(projectId);
  if (!organization) throw notFound("project");
  if (!(await deps.issueArchiveEnabled(organization))) throw archiveOff();
}

function refused(result: Exclude<ArchiveResult, { ok: true }>): McpOperationError {
  if (result.reason === "forbidden") return archiveOff();
  if (result.reason === "invalid") return invalidParams(result.message);
  return new McpOperationError("conflict", result.message, { reason: result.reason });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An issue id as get_session_issues or get_agent_health gives it: `kind:subject`, or `health:<id>`. */
export function issueRefOf(issueId: string): IssueRef {
  if (issueId.startsWith("health:")) return { kind: "health_issue", signalId: issueId.slice(7) };
  if (UUID.test(issueId)) return { kind: "health_issue", signalId: issueId };
  const at = issueId.indexOf(":");
  if (at <= 0) throw invalidParams("issueId is kind:subject (get_session_issues) or health:<id>.");
  return {
    kind: "session_issue",
    issueKind: issueId.slice(0, at),
    subjectKey: issueId.slice(at + 1),
  };
}

/** A fix id as list_fixes gives it, archived or open: `session:`, `craft:`, `rewrite:` or `ability:` and its id. */
export function fixRefOf(fixId: string, open: FixesModel | null): FixRef {
  const [prefix, id = ""] = [
    fixId.slice(0, fixId.indexOf(":")),
    fixId.slice(fixId.indexOf(":") + 1),
  ];
  if (prefix === "craft") return { kind: "drafted_fix", proposalId: id };
  if (prefix === "rewrite") return { kind: "rewrite", proposalId: id };
  if (prefix === "session") {
    // An open fix can stand for several stored issues: all of them go together.
    const fix = open ? findFix(open.open, fixId) : null;
    const ids = fix
      ? [
          fix.sourceId,
          ...fix.aliases.flatMap((alias) =>
            alias.startsWith("session:") ? [alias.slice("session:".length)] : [],
          ),
        ]
      : [id];
    return { kind: "session_fix", issueIds: [...new Set(ids)] };
  }
  if (prefix === "ability") return { kind: "ability_fix", subjectKey: id };
  throw invalidParams("Only a session:, craft:, rewrite: or ability: fix can be archived.");
}

export function archiveOperations(deps: ArchiveOperationDeps = defaultArchiveDeps): McpOperation[] {
  return [
    defineOperation({
      id: "set_issue_archived",
      domain: "writes",
      title: "Archive or put back an issue",
      description:
        "Changes something: archive an issue (archived: true) so it leaves the issue list and its Pareto, is kept, and no reading brings it back; or put an archived one back (archived: false). Takes a session issue's id from get_session_issues (kind:subject) or an Agent health issue's (health:<id>). get_session_issues with includeArchived lists the archived ones.",
      keywords: ["archive issue", "put back issue", "hide issue", "restore issue", "no benefit"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        issueId: z
          .string()
          .min(3)
          .max(1_100)
          .describe("The issue id: kind:subject from get_session_issues, or health:<id>."),
        archived: z.boolean().describe("true archives the issue; false puts it back."),
      }),
      async execute(ctx, params) {
        await requireArchive(deps, ctx.projectId);
        const ref = issueRefOf(params.issueId);
        const result = await deps.setIssueArchived({
          projectId: ctx.projectId,
          enabled: true,
          ref,
          archived: params.archived,
          by: mcpActor(ctx.auth, ctx.projectId),
          now: deps.now(),
        });
        if (!result.ok) throw refused(result);
        const event = archiveEventName("issue", params.archived);
        await deps.trackServerEvent(
          event,
          mcpEventContext(ctx),
          archiveEventProperties(event, ref.kind, result.changed, "mcp"),
        );
        return {
          data: { issueId: params.issueId, archived: params.archived },
          hint: params.archived
            ? "Archived. set_issue_archived with archived: false puts it back."
            : "Put back: it is in get_session_issues' list again.",
        };
      },
    }),
    defineOperation({
      id: "set_fix_archived",
      domain: "writes",
      title: "Archive or put back a fix",
      description:
        "Changes something: archive a fix (archived: true) so it leaves the Fixes list and is kept, or put an archived one back (archived: false). Takes a fix id from list_fixes: session:, craft:, rewrite: or ability:. A drafted change or a rewrite a newer reading replaced cannot be put back. list_fixes with includeArchived lists the archived ones.",
      keywords: ["archive fix", "put back fix", "dismiss fix", "restore fix", "no benefit"],
      scope: "project",
      mutates: true,
      contentAccess: "none",
      params: z.object({
        ...projectScoped,
        fixId: z
          .string()
          .min(3)
          .max(200)
          .describe(
            "A fix id from list_fixes (open or archived): session:<id>, craft:<id>, rewrite:<id> or ability:<id>.",
          ),
        archived: z.boolean().describe("true archives the fix; false puts it back."),
      }),
      async execute(ctx, params) {
        await requireArchive(deps, ctx.projectId);
        const open =
          params.archived && params.fixId.startsWith("session:")
            ? await deps.loadProjectFixes(ctx.projectId, params.fixId)
            : null;
        const ref = fixRefOf(params.fixId, open);
        const result = await deps.setFixArchived({
          projectId: ctx.projectId,
          enabled: true,
          ref,
          archived: params.archived,
          by: mcpActor(ctx.auth, ctx.projectId),
          now: deps.now(),
        });
        if (!result.ok) throw refused(result);
        const event = archiveEventName("fix", params.archived);
        await deps.trackServerEvent(
          event,
          mcpEventContext(ctx),
          archiveEventProperties(event, ref.kind, result.changed, "mcp"),
        );
        return {
          data: { fixId: params.fixId, archived: params.archived },
          hint: params.archived
            ? "Archived. set_fix_archived with archived: false puts it back."
            : "Put back: list_fixes shows it again.",
        };
      },
    }),
  ];
}
