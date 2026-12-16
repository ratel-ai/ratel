import { createHash } from "node:crypto";
import { getDb } from "@/lib/platform/db/client";
import { FIX_KIND_LABELS } from "@/lib/views/fixes/kinds";
import type { Fix, FixEvidence, PromptEditDetail } from "@/lib/views/fixes/types";
import { VERSION_SOURCE_WORDS, VERSION_SOURCES, type VersionSource } from "./domain/active";
import type { PromptEditProposalRow } from "./schema";
import { listShownProposals } from "./store";

/**
 * Proposed prompt edits as fixes (RTL-2303): the source `prompt` of Improvements, and the facts
 * the fix's stage reads (`agents/fix-requests/inputs.ts`). A proposal is a fix once it has a
 * change, or once it waits for a person (a refused budget, a blocked pull request).
 *
 * The version key names the base, the candidate and the live version: an edit of the candidate
 * or a new live version moves it, so a person's open request on the old one closes as obsolete.
 */

type Db = ReturnType<typeof getDb>;

type ShownProposal = Awaited<ReturnType<typeof listShownProposals>>[number];

/** What the stage of a prompt-edit fix reads, by fix id. */
export type PromptFixFacts = {
  versionKey: string;
  /** The live Catalog prompt moved past the base and the change is not published. */
  baseMoved: boolean;
  /** A pull request with the change is open: the fix is applying, never shipped. */
  pullRequestOpen: boolean;
  /** Why the change cannot be applied without a person, when it cannot. */
  blockedReason: string | null;
  /** The draft was refused by the daily model budget. */
  budgetRefused: boolean;
  /**
   * What a sandbox test of the change pins (RTL-2304): a Catalog prompt's base version and its
   * candidate. Null when the change cannot be tested that way (a prompt in code, no candidate, a
   * change that is published, applying or blocked, or a base that is no longer live).
   */
  testable: {
    promptId: string;
    promptName: string;
    baseVersion: number;
    baseLabel: string;
    candidateId: string;
    candidateLabel: string;
  } | null;
};

const AS_FIX: ReadonlySet<string> = new Set([
  "ready",
  "published",
  "pr_open",
  "blocked",
  "budget_refused",
]);

const MAX_TRACES_SHOWN = 10;

export async function loadPromptEditFixes(
  projectId: string,
  now: Date,
  db: Pick<Db, "select"> = getDb(),
): Promise<Fix[]> {
  const rows = await listShownProposals(projectId, now, db);
  return rows.filter((row) => AS_FIX.has(row.status)).map((row) => fixOf(projectId, row));
}

/** The stage facts of each prompt-edit fix of the project, by fix id. */
export async function promptFixFacts(
  projectId: string,
  now: Date,
  db: Pick<Db, "select"> = getDb(),
): Promise<Map<string, PromptFixFacts>> {
  const rows = await listShownProposals(projectId, now, db);
  return new Map(
    rows.filter((row) => AS_FIX.has(row.status)).map((row) => [fixIdOf(row.id), factsOf(row)]),
  );
}

export function fixIdOf(proposalId: string): string {
  return `prompt:${proposalId}`;
}

/** The proposal id of a `prompt:<id>` fix, or null for any other fix. */
export function proposalIdOf(fixId: string): string | null {
  return fixId.startsWith("prompt:") ? fixId.slice("prompt:".length) : null;
}

function factsOf(row: ShownProposal): PromptFixFacts {
  return {
    versionKey: versionKeyOf(row),
    baseMoved: baseMoved(row),
    pullRequestOpen: row.status === "pr_open",
    blockedReason:
      row.status === "blocked" ? (row.blockedReason ?? "The change is blocked.") : null,
    budgetRefused: row.status === "budget_refused",
    testable: testableOf(row),
  };
}

function testableOf(row: ShownProposal): PromptFixFacts["testable"] {
  if (row.target !== "catalog" || row.status !== "ready" || baseMoved(row)) return null;
  if (!row.promptId || !row.candidateId || !/^\d+$/.test(row.baseVersion)) return null;
  return {
    promptId: row.promptId,
    promptName: row.promptName,
    baseVersion: Number(row.baseVersion),
    baseLabel: `v${row.baseVersion}`,
    candidateId: row.candidateId,
    candidateLabel: `candidate on v${row.baseVersion}`,
  };
}

function versionKeyOf(row: ShownProposal): string {
  return createHash("sha256")
    .update(
      [
        row.baseVersion,
        row.candidateId ?? "-",
        createHash("sha256")
          .update(row.candidateText ?? "")
          .digest("hex"),
        `live:${row.liveVersion ?? "-"}`,
      ].join("\n"),
    )
    .digest("hex")
    .slice(0, 32);
}

function baseMoved(row: ShownProposal): boolean {
  if (row.target !== "catalog" || row.status === "published") return false;
  return row.liveVersion !== null && String(row.liveVersion) !== row.baseVersion;
}

function fixOf(projectId: string, row: ShownProposal): Fix {
  const evidence = (row.evidence ?? {}) as {
    traceIds?: string[];
    errors?: string[];
    failedRuns?: number;
    windowDays?: number;
  };
  const failedRuns = evidence.failedRuns ?? 0;
  const catalog = row.target === "catalog";
  const baseLabel = catalog ? `v${row.baseVersion}` : `commit ${row.baseVersion.slice(0, 7)}`;
  const facts = factsOf(row);
  const detail: PromptEditDetail = {
    source: "prompt",
    proposalId: row.id,
    target: row.target as "catalog" | "code",
    promptId: row.promptId,
    codeAgentId: row.codeAgentId,
    promptName: row.promptName,
    promptHref: catalog ? `/project/${projectId}/catalogs/prompts` : null,
    status: row.status,
    baseLabel,
    baseVersion: row.baseVersion,
    baseText: row.baseText,
    liveVersion: row.liveVersion,
    candidateId: row.candidateId,
    candidateText: row.candidateText,
    candidateLabel: row.publishedVersion ? `v${row.publishedVersion}` : `candidate on ${baseLabel}`,
    summary: row.summary,
    pattern: row.pattern,
    evidence: {
      failedRuns,
      windowDays: evidence.windowDays ?? 7,
      traces: (evidence.traceIds ?? []).slice(0, MAX_TRACES_SHOWN).map((id) => ({
        id,
        href: `/project/${projectId}/traces/${encodeURIComponent(id)}`,
      })),
      errors: evidence.errors ?? [],
      versionSource: sourceOf(row.versionSource),
    },
    baseMoved: facts.baseMoved,
    blockedReason: facts.blockedReason,
    prUrl: row.prUrl,
    publishedVersion: row.publishedVersion,
    // Restore stays while the published version is the live one; after that, the prompt's history.
    restoreVersion:
      catalog && row.status === "published" && String(row.liveVersion) === row.publishedVersion
        ? Number(row.baseVersion)
        : null,
    versionKey: facts.versionKey,
  };
  const why = `${failedRuns} failed ${failedRuns === 1 ? "run" : "runs"} with ${row.promptName} ${baseLabel}: ${row.pattern}`;
  return {
    id: fixIdOf(row.id),
    source: "prompt",
    sourceId: row.id,
    aliases: [],
    title: `Edit the prompt ${row.promptName}`,
    short: "Edit a prompt",
    why,
    kind: "prompt-edit",
    kindLabel: FIX_KIND_LABELS["prompt-edit"],
    group: "prompts",
    status: "open",
    subject: { tools: [], tasks: [], topics: [] },
    effect: null,
    gain: null,
    evidence: evidenceOf(failedRuns, sourceOf(row.versionSource)),
    issues: [],
    actions: {
      apply: false,
      dismiss: false,
      revert: false,
      catalogHref: detail.promptHref,
      copy: row.candidateText
        ? { label: "Copy the proposed prompt", text: row.candidateText }
        : null,
      descriptionHref: null,
    },
    detail,
    // Resolves failed runs: ranked with the fixes that resolve an issue, by how many runs.
    rank: { tier: 1, score: failedRuns, count: failedRuns },
    appliedAt: null,
    foundAt: row.createdAt.toISOString(),
  };
}

function evidenceOf(failedRuns: number, source: VersionSource): FixEvidence {
  const strength = failedRuns >= 20 ? "strong" : failedRuns >= 8 ? "solid" : "early";
  return {
    strength,
    label: strength === "strong" ? "Strong" : strength === "solid" ? "Solid" : "Early",
    detail: `${failedRuns} failed runs on one prompt version (${VERSION_SOURCE_WORDS[source].short})`,
  };
}

/** A stored source; an unknown one reads as the weakest. */
function sourceOf(stored: string): VersionSource {
  return VERSION_SOURCES.find((source) => source === stored) ?? "live_at_time";
}

export type { PromptEditProposalRow };
