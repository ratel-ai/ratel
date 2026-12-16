import { posix } from "node:path";
import { and, eq } from "drizzle-orm";
import { getPromptVersion, publishPromptVersion } from "@/lib/catalog/agent-config/queries";
import type { getDb } from "@/lib/platform/db/client";
import { codeAgents } from "@/lib/views/repositories/code-agents/schema";
import type { GitHubApp, RepositoryRef } from "@/lib/views/repositories/github/port";
import type { SetupLink } from "@/lib/views/repositories/setup/service";
import { fixIdOf } from "./fixes";
import { type PromptEditProposalRow, promptEditProposals } from "./schema";
import { getProposal, updateProposal } from "./store";

/**
 * What a person does with a proposed prompt edit (RTL-2303), the same from the fix's panel and
 * from MCP. Each is an explicit act; nothing here runs on its own.
 *
 * - `publish` (a Catalog prompt): the candidate becomes the next live version, only on the version
 *   it was drafted on (compare-and-swap on the live row). The shipment is recorded.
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
  recordShipment(input: {
    projectId: string;
    fixId: string;
    version: string;
    shippedBy: string;
  }): Promise<void>;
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

export async function publishPromptEdit(
  input: { projectId: string; proposalId: string; actor: string },
  deps: ApplyDeps,
): Promise<ApplyResult> {
  const proposal = await getProposal(input.projectId, input.proposalId, deps.db);
  if (!proposal) return notFound();
  if (proposal.target !== "catalog" || !proposal.promptId || !proposal.candidateId) {
    return invalid(
      "Only a Catalog prompt is published here. A prompt in code goes by a pull request.",
    );
  }
  if (proposal.status === "published") return conflict("This change is published already.");
  if (proposal.status !== "ready") return invalid("This change is not ready to publish.");
  const result = await publishPromptVersion(
    input.projectId,
    proposal.promptId,
    {
      candidateId: proposal.candidateId,
      expectedVersion: Number(proposal.baseVersion),
      actor: input.actor,
    },
    deps.db,
  );
  if (!result.ok) {
    if (result.reason === "not_found") return notFound();
    if (result.reason === "name_conflict") return conflict("Another live prompt has this name.");
    // Another publish of the same candidate won the race: the candidate has its version now.
    const candidate = await getPromptVersion(input.projectId, proposal.candidateId, deps.db);
    if (candidate?.version != null) return conflict("This change is published already.");
    return {
      ok: false,
      error: "stale",
      message:
        "The live prompt changed since this draft. Draft the change again on the live version.",
    };
  }
  const updated = await markCandidatePublished(
    {
      projectId: input.projectId,
      candidateId: proposal.candidateId,
      version: result.row.version,
      actor: input.actor,
    },
    deps,
  );
  return { ok: true, proposal: updated ?? proposal };
}

/**
 * After a candidate was published (here, or by `publish_prompt` with its `candidateId`): its
 * proposal is published and the shipment of its fix is recorded. A candidate of no proposal
 * changes nothing. Idempotent: a proposal published already is left as it is.
 */
export async function markCandidatePublished(
  input: { projectId: string; candidateId: string; version: number; actor: string },
  deps: Pick<ApplyDeps, "db" | "recordShipment" | "afterChange">,
): Promise<PromptEditProposalRow | null> {
  const [proposal] = await deps.db
    .select()
    .from(promptEditProposals)
    .where(
      and(
        eq(promptEditProposals.projectId, input.projectId),
        eq(promptEditProposals.candidateId, input.candidateId),
      ),
    )
    .limit(1);
  if (!proposal) return null;
  const updated = await updateProposal(
    proposal.id,
    { status: "published", publishedVersion: String(input.version) },
    deps.db,
    ["ready", "failed", "budget_refused", "blocked"],
  );
  if (!updated) return proposal;
  await deps.recordShipment({
    projectId: input.projectId,
    fixId: fixIdOf(proposal.id),
    version: `${proposal.promptName} v${input.version}`,
    shippedBy: input.actor,
  });
  await deps.afterChange(input.projectId);
  return updated;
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
