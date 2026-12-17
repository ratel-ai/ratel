import { posix } from "node:path";
import { and, eq } from "drizzle-orm";
import { getPromptVersion, publishPromptVersion } from "@/lib/catalog/agent-config/queries";
import type { getDb } from "@/lib/platform/db/client";
import { codeAgents } from "@/lib/views/repositories/code-agents/schema";
import type { GitHubApp, RepositoryRef } from "@/lib/views/repositories/github/port";
import type { SetupLink } from "@/lib/views/repositories/setup/service";
import { fixIdOf, proposalIdOf } from "./fixes";
import { type PromptEditProposalRow, promptEditProposals } from "./schema";
import { getProposal, updateProposal } from "./store";

/**
 * What a person does with a proposed prompt edit (RTL-2303), the same from the fix's panel and
 * from MCP. Each is an explicit act; nothing here runs on its own.
 *
 * - `publish` (a Catalog prompt): only as the approval of the fix's request, once its sandbox test
 *   passed ("Approve & publish", `catalogPublisher`). The exact tested candidate becomes the next
 *   live version, only on the version it was drafted on (compare-and-swap on the live row), and the
 *   shipment is recorded, in the decision's transaction.
 * - `restore` (after a publish): the version the candidate replaced is published again, only
 *   while the published version is still the live one.
 * - `openPullRequest` (a prompt in code): a branch `ratel/prompt-edit-<id>` with the change and a
 *   pull request into the default branch. An open pull request is applying, never shipped.
 *   Without a link, an installation with write access, or the prompt's text in the agent's folder,
 *   the proposal is `blocked` with the reason: the fix then asks a person.
 */

export type ApplyDeps = {
  db: Db;
  github: {
    app: GitHubApp | null;
    link(projectId: string, repositoryId: number): Promise<SetupLink | null>;
  };
  /** After a change of the proposal: its fix's requests are brought in line. */
  afterChange(projectId: string): Promise<void>;
};

export type ApplyError = "not_found" | "invalid" | "conflict" | "stale" | "blocked";

export type ApplyResult =
  | { ok: true; proposal: PromptEditProposalRow }
  | { ok: false; error: ApplyError; message: string };

type Db = ReturnType<typeof getDb>;

/** The most files of the agent's folder read to find a code prompt. */
const MAX_FILES_READ = 60;
const MAX_FILE_BYTES = 512 * 1024;
const CODE_FILE = /\.(py|ts|tsx|js|jsx|mjs|cjs|md|txt|ya?ml|json|toml|jinja2?|j2|prompt)$/i;

/**
 * The publish of a tested Catalog candidate, as the approval of its fix's request:
 * "Approve & publish" is one act. The decision (`agents/fix-requests/decide.ts`) calls `publish`
 * in its own transaction, after it locked the request, so the request, its card, the live prompt,
 * the proposal and the shipment change together or not at all.
 */
export type CatalogPublisher = {
  /**
   * What approving the fix publishes: a Catalog prompt edit's candidate; null for any other fix.
   * `db` reads in the caller's transaction.
   */
  target(projectId: string, fixId: string, db?: Tx): Promise<PublishTarget | null>;
  /**
   * In the caller's transaction: publish the fix's candidate on the version it was drafted and
   * tested on. A candidate published already answers its version (`already`), so a retry never
   * makes a second version. A refusal writes nothing.
   */
  publish(
    tx: Tx,
    input: { projectId: string; fixId: string; actor: string },
  ): Promise<CandidatePublish>;
};

export type PublishTarget = {
  promptId: string;
  promptName: string;
  nextVersion: number;
  /** The version the candidate became, once it is published. */
  publishedVersion: number | null;
};

export type CandidatePublish =
  | { ok: true; promptId: string; promptName: string; version: number; already: boolean }
  | { ok: false; error: "invalid" | "conflict" | "stale"; message: string };

export type ShipmentInput = {
  projectId: string;
  fixId: string;
  version: string;
  shippedBy: string;
};

/** A transaction of the decision: the publish writes in it. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const STALE_LIVE =
  "The live prompt changed since this candidate was tested. Nothing was published: a new draft and test start on the live version.";
const STALE_CANDIDATE =
  "The candidate changed since its test. Nothing was published: it is tested again before a person is asked.";

export function catalogPublisher(deps: {
  db: Db;
  /** Records the fix's shipment, in the same transaction. */
  recordShipment(input: ShipmentInput, tx: Tx): Promise<void>;
}): CatalogPublisher {
  return {
    async target(projectId, fixId, db) {
      const proposalId = proposalIdOf(fixId);
      if (!proposalId) return null;
      const proposal = await getProposal(projectId, proposalId, (db ?? deps.db) as Db);
      return proposal ? targetOf(proposal) : null;
    },
    publish: (tx, input) => publishCandidate(tx, input, deps),
  };
}

async function publishCandidate(
  tx: Tx,
  input: { projectId: string; fixId: string; actor: string },
  deps: { recordShipment(input: ShipmentInput, tx: Tx): Promise<void> },
): Promise<CandidatePublish> {
  const proposalId = proposalIdOf(input.fixId);
  const [proposal] = proposalId
    ? await tx
        .select()
        .from(promptEditProposals)
        .where(
          and(
            eq(promptEditProposals.projectId, input.projectId),
            eq(promptEditProposals.id, proposalId),
          ),
        )
        .for("update")
    : [];
  const target = proposal ? targetOf(proposal) : null;
  if (!proposal || !target || !proposal.candidateId) {
    return refuse("invalid", "Only a tested Catalog prompt edit is published on approval.");
  }
  if (proposal.status === "published" && proposal.publishedVersion) {
    return {
      ok: true,
      promptId: target.promptId,
      promptName: proposal.promptName,
      version: Number(proposal.publishedVersion),
      already: true,
    };
  }
  if (proposal.status !== "ready")
    return refuse("conflict", "This change is not ready to publish.");
  // The exact candidate that was tested: its text is the proposal's, and it is not published yet.
  const candidate = await getPromptVersion(input.projectId, proposal.candidateId, tx);
  if (!candidate || candidate.version !== null || candidate.text !== proposal.candidateText) {
    return refuse("stale", STALE_CANDIDATE);
  }
  const published = await publishPromptVersion(
    input.projectId,
    target.promptId,
    {
      candidateId: proposal.candidateId,
      expectedVersion: Number(proposal.baseVersion),
      actor: input.actor,
    },
    tx,
  );
  if (!published.ok) {
    if (published.reason === "name_conflict") {
      return refuse("conflict", "Another live prompt has this name. Nothing was published.");
    }
    return refuse("stale", STALE_LIVE);
  }
  const version = published.row.version;
  const updated = await updateProposal(
    proposal.id,
    { status: "published", publishedVersion: String(version) },
    tx as unknown as Db,
    ["ready"],
  );
  // The proposal row is locked: a miss here is a bug, and it rolls the whole decision back.
  if (!updated) throw new Error("The prompt edit changed while it was published.");
  await deps.recordShipment(
    {
      projectId: input.projectId,
      fixId: fixIdOf(proposal.id),
      version: `${proposal.promptName} v${version}`,
      shippedBy: input.actor,
    },
    tx,
  );
  return {
    ok: true,
    promptId: target.promptId,
    promptName: proposal.promptName,
    version,
    already: false,
  };
}

/** What approving this proposal publishes: its Catalog prompt's next version. */
function targetOf(proposal: PromptEditProposalRow): PublishTarget | null {
  // The same rule as `publishTargetOf` (`views/fix-requests/handoff.ts`), on the stored row.
  if (
    proposal.target !== "catalog" ||
    !proposal.promptId ||
    !proposal.candidateId ||
    !/^\d+$/.test(proposal.baseVersion)
  ) {
    return null;
  }
  return {
    promptId: proposal.promptId,
    promptName: proposal.promptName,
    nextVersion: Number(proposal.baseVersion) + 1,
    publishedVersion:
      proposal.status === "published" && proposal.publishedVersion
        ? Number(proposal.publishedVersion)
        : null,
  };
}

function refuse(
  error: "invalid" | "conflict" | "stale",
  message: string,
): Extract<CandidatePublish, { ok: false }> {
  return { ok: false, error, message };
}

export async function restorePromptEdit(
  input: { projectId: string; proposalId: string; actor: string },
  deps: ApplyDeps,
): Promise<ApplyResult> {
  const proposal = await getProposal(input.projectId, input.proposalId, deps.db);
  if (!proposal) return notFound();
  if (proposal.status !== "published" || !proposal.promptId || !proposal.publishedVersion) {
    return invalid("Only a published change can be restored.");
  }
  const result = await publishPromptVersion(
    input.projectId,
    proposal.promptId,
    {
      version: Number(proposal.baseVersion),
      expectedVersion: Number(proposal.publishedVersion),
      actor: input.actor,
    },
    deps.db,
  );
  if (!result.ok) {
    if (result.reason === "not_found") return notFound();
    return conflict(
      "The live prompt changed since this change was published. Restore a version from the prompt's history (list_prompt_versions, then publish_prompt with its version).",
    );
  }
  await deps.afterChange(input.projectId);
  return { ok: true, proposal };
}

export async function openPromptEditPullRequest(
  input: { projectId: string; proposalId: string; actor: string },
  deps: ApplyDeps,
): Promise<ApplyResult> {
  const proposal = await getProposal(input.projectId, input.proposalId, deps.db);
  if (!proposal) return notFound();
  if (proposal.target !== "code" || !proposal.codeAgentId || !proposal.candidateText) {
    return invalid("Only a prompt in code goes by a pull request. Publish a Catalog prompt.");
  }
  if (proposal.status === "pr_open") return conflict(`The pull request is open: ${proposal.prUrl}`);
  if (proposal.status !== "ready" && proposal.status !== "blocked") {
    return invalid("This change is not ready.");
  }
  const blocked = async (reason: string): Promise<ApplyResult> => {
    await updateProposal(proposal.id, { status: "blocked", blockedReason: reason }, deps.db);
    await deps.afterChange(input.projectId);
    return { ok: false, error: "blocked", message: reason };
  };
  const [agent] = await deps.db
    .select({ repositoryId: codeAgents.repositoryId, folder: codeAgents.folder })
    .from(codeAgents)
    .where(and(eq(codeAgents.projectId, input.projectId), eq(codeAgents.id, proposal.codeAgentId)))
    .limit(1);
  if (!agent) return blocked("The agent of this prompt is no longer in the linked repository.");
  const app = deps.github.app;
  if (!app) return blocked("This deployment has no GitHub App: make the change by hand.");
  const link = await deps.github.link(input.projectId, agent.repositoryId);
  if (!link || link.installationId === null) {
    return blocked("Link the agent's repository with the GitHub App to open a pull request.");
  }
  if (!link.granted) {
    return blocked(
      "The GitHub App cannot write to the agent's repository. Give it write access, then try again.",
    );
  }
  const repository: RepositoryRef = {
    installationId: link.installationId,
    fullName: link.fullName,
  };
  try {
    const head = await app.branchHead(repository, link.defaultBranch);
    const found = await findPrompt(app, repository, head, agent.folder, proposal.baseText);
    if (!found) {
      return blocked(
        `The prompt's text is not in ${agent.folder || "the repository"} on ${link.defaultBranch} as Ratel read it. Make the change by hand.`,
      );
    }
    const branch = `ratel/prompt-edit-${proposal.id.slice(0, 8)}`;
    // A function replacer: the candidate's `$&` or `$$` stays as it is written.
    const content = found.content.replace(found.text, () =>
      encodeLike(found.text, proposal.candidateText as string, proposal.baseText),
    );
    await app.writeBranch(repository, {
      branch,
      baseSha: head,
      force: true,
      message: `Edit the prompt ${proposal.promptName}`,
      files: { [found.path]: content },
    });
    const pullRequest =
      (await app.findOpenPullRequest(repository, branch)) ??
      (await app.createPullRequest(repository, {
        title: `Edit the prompt ${proposal.promptName}`,
        body: pullRequestBody(proposal),
        head: branch,
        base: link.defaultBranch,
      }));
    const updated = await updateProposal(
      proposal.id,
      { status: "pr_open", prUrl: pullRequest.url, blockedReason: null },
      deps.db,
    );
    await deps.afterChange(input.projectId);
    return { ok: true, proposal: updated ?? proposal };
  } catch {
    return blocked("GitHub refused the pull request. Check the App's access, then try again.");
  }
}

/**
 * The file of the agent's folder that holds the prompt's text exactly once, as written or as a
 * string with `\n` escapes. Null when no file or more than one place holds it.
 */
async function findPrompt(
  app: GitHubApp,
  repository: RepositoryRef,
  sha: string,
  folder: string,
  text: string,
): Promise<{ path: string; content: string; text: string } | null> {
  const tree = await app.readTree(repository, sha);
  const prefix = folder ? `${posix.normalize(folder)}/` : "";
  const files = tree.entries
    .filter(
      (entry) =>
        entry.type === "file" &&
        entry.path.startsWith(prefix) &&
        CODE_FILE.test(entry.path) &&
        (entry.size ?? 0) <= MAX_FILE_BYTES,
    )
    .slice(0, MAX_FILES_READ);
  const forms = [...new Set([text, escaped(text)])];
  const hits: { path: string; content: string; text: string }[] = [];
  for (const file of files) {
    const content = await app.readFile(repository, sha, file.path);
    if (content === null) continue;
    for (const form of forms) {
      const at = content.indexOf(form);
      if (at < 0) continue;
      if (content.indexOf(form, at + 1) >= 0) return null;
      hits.push({ path: file.path, content, text: form });
    }
    if (hits.length > 1) return null;
  }
  return hits.length === 1 ? hits[0]! : null;
}

function escaped(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

/** The candidate in the form the base was found in. */
function encodeLike(found: string, candidate: string, base: string): string {
  return found === base ? candidate : escaped(candidate);
}

function pullRequestBody(proposal: PromptEditProposalRow): string {
  const evidence = (proposal.evidence ?? {}) as { failedRuns?: number; traceIds?: string[] };
  return [
    `Ratel proposes a minimal change to the prompt \`${proposal.promptName}\`, drafted on commit \`${proposal.baseVersion.slice(0, 12)}\`.`,
    "",
    proposal.summary,
    "",
    `It stands on ${evidence.failedRuns ?? 0} failed runs with the same failure: ${proposal.pattern}.`,
    proposal.versionSource === "live_at_time"
      ? "The prompt version of the runs is inferred from the agent that ran them: check that this is the prompt they used."
      : proposal.versionSource === "text_match"
        ? "The prompt version of the runs is matched by their prompt text."
        : "Each run named this prompt version.",
    "",
    "Review the change before you merge it. Ratel never merges.",
  ].join("\n");
}

function notFound(): ApplyResult {
  return { ok: false, error: "not_found", message: "This prompt edit does not exist." };
}

function invalid(message: string): ApplyResult {
  return { ok: false, error: "invalid", message };
}

function conflict(message: string): ApplyResult {
  return { ok: false, error: "conflict", message };
}
