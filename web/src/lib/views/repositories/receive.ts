import type { FlagSubject } from "@/lib/contracts/feature-flags";
import type { CommitInput, RepositoryLink } from "./store";
import { decideCommit, parseGitHubEvent, verifySignature } from "./webhook";

/**
 * One GitHub webhook delivery: `POST /api/v1/github/webhook`. Without a webhook secret, or with
 * `githubRepositories` off for every organization, the route does not exist (404). A delivery GitHub did not sign is refused before its body is
 * read. A commit is recorded only for projects with `githubRepositories` on; a repository that
 * only flag-off projects link answers as one nobody links.
 */
export type ReceiveDeps = {
  secret: string | undefined;
  /** The flag is off for every organization: known with no organization, so 404 comes first. */
  offForAll(): boolean;
  linksForRepository(repositoryId: number): Promise<RepositoryLink[]>;
  enabled(subject: FlagSubject): Promise<boolean>;
  recordCommit(input: CommitInput): Promise<{ id: string; created: boolean }>;
};

export type ReceiveInput = { event: string | null; signature: string | null; body: string };

export type ReceiveResult =
  | { status: 404 | 401 | 400; body: null }
  | { status: 202; body: { ignored: string } }
  | {
      status: 202;
      body: {
        recorded: { projectId: string; commitId: string; status: string; created: boolean }[];
        skipped: { projectId: string; reason: string }[];
      };
    };

/** GitHub caps a delivery at 25 MB; a larger body is refused before it is read in full. */
export const MAX_WEBHOOK_BYTES = 25 * 1024 * 1024;

export type HandleDeps = ReceiveDeps & {
  /** The size cap, `MAX_WEBHOOK_BYTES` unless a test sets another. */
  maxBytes?: number;
  /** Called with the result of each delivery that reached the decision. */
  onReceived?(result: ReceiveResult): void;
};

/** The route: the 404 gates, the size cap, then `receiveWebhook` on the body. */
export async function handleWebhook(request: Request, deps: HandleDeps): Promise<Response> {
  if (!deps.secret || deps.offForAll()) return new Response(null, { status: 404 });
  const max = deps.maxBytes ?? MAX_WEBHOOK_BYTES;
  if (Number(request.headers.get("content-length") ?? 0) > max) {
    return new Response(null, { status: 413 });
  }
  const body = await request.text();
  if (Buffer.byteLength(body) > max) return new Response(null, { status: 413 });
  const result = await receiveWebhook(
    {
      event: request.headers.get("x-github-event"),
      signature: request.headers.get("x-hub-signature-256"),
      body,
    },
    deps,
  );
  deps.onReceived?.(result);
  return result.body === null
    ? new Response(null, { status: result.status })
    : Response.json(result.body, { status: result.status });
}

export async function receiveWebhook(
  input: ReceiveInput,
  deps: ReceiveDeps,
): Promise<ReceiveResult> {
  if (!deps.secret || deps.offForAll()) return { status: 404, body: null };
  if (!verifySignature(deps.secret, input.body, input.signature)) {
    return { status: 401, body: null };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(input.body);
  } catch {
    return { status: 400, body: null };
  }
  const event = parseGitHubEvent(input.event ?? "", payload);
  if ("ignored" in event) return { status: 202, body: { ignored: event.ignored } };

  const links = await deps.linksForRepository(event.repositoryId);
  const on: RepositoryLink[] = [];
  for (const link of links) {
    const subject = { organizationId: link.organizationId, projectId: link.projectId };
    if (await deps.enabled(subject).catch(() => false)) on.push(link);
  }
  if (on.length === 0) {
    return { status: 202, body: { ignored: "no project takes this repository" } };
  }

  const recorded: { projectId: string; commitId: string; status: string; created: boolean }[] = [];
  const skipped: { projectId: string; reason: string }[] = [];
  for (const link of on) {
    const decision = decideCommit(link, event);
    if (decision.action === "skip") {
      skipped.push({ projectId: link.projectId, reason: decision.reason });
      continue;
    }
    const status = "queued";
    const { id, created } = await deps.recordCommit({
      projectId: link.projectId,
      repositoryId: event.repositoryId,
      sha: event.sha,
      baseSha: event.baseSha,
      branch: event.branch,
      pullRequest: event.pullRequest,
      title: event.title,
      author: event.author,
      status,
      reason: null,
    });
    recorded.push({ projectId: link.projectId, commitId: id, status, created });
  }
  return { status: 202, body: { recorded, skipped } };
}
