import { createHash } from "node:crypto";
import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { readBodyWithCap } from "@/lib/platform/http/read-body-with-cap";
import {
  type HandlerBody,
  type HandlerDeps,
  type RecordedCommit,
  type SkippedProject,
  type WebhookHandler,
  webhookHandlers,
} from "./handlers";
import type { RepositoryLink } from "./store";
import { verifySignature } from "./webhook";

/**
 * One GitHub webhook delivery: `POST /api/v1/github/webhook`. Without a webhook secret, or with
 * `githubRepositories` off for every organization, the route does not exist (404). A delivery
 * GitHub did not sign is refused before its body is read. The receiver is a dispatcher: it gives
 * each handler of the event (`handlers/index.ts`) the links that have `githubRepositories` on. A
 * repository that only flag-off projects link answers as one nobody links. A delivery id, or a
 * signed body (its event and SHA-256), that was already handled is acknowledged and does nothing.
 */
export type ReceiveDeps = HandlerDeps & {
  secret: string | undefined;
  /** The flag is off for every organization: known with no organization, so 404 comes first. */
  offForAll(): boolean;
  linksForRepository(repositoryId: number): Promise<RepositoryLink[]>;
  enabled(subject: FlagSubject): Promise<boolean>;
  /** Without it, deliveries are not deduplicated. */
  deliveries?: DeliveryLog;
};

/**
 * The GitHub deliveries Ratel handled, by their `X-GitHub-Delivery` id and by `body:<sha256>` of
 * their event and signed body.
 */
export type DeliveryLog = {
  /** Marks a delivery as handled. False when it already was. */
  claim(delivery: string, event: string): Promise<boolean>;
  /** Forgets a claimed delivery whose handling failed, so that GitHub's redelivery runs again. */
  release(delivery: string): Promise<void>;
};

export type ReceiveInput = {
  event: string | null;
  signature: string | null;
  body: string;
  /** GitHub's `X-GitHub-Delivery` id. */
  delivery?: string | null;
};

/** A handled delivery: the commits recorded, the projects skipped, and each handler's own keys. */
export type DeliveryBody = HandlerBody & { recorded: RecordedCommit[]; skipped: SkippedProject[] };

export type ReceiveResult =
  | { status: 404 | 401 | 400; body: null }
  | { status: 202; body: { ignored: string } }
  | { status: 202; body: DeliveryBody };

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
  // A chunked body has no content-length: the read stops at the cap.
  const read = await readBodyWithCap(request, deps.maxBytes ?? MAX_WEBHOOK_BYTES);
  if (!read.ok) return new Response(null, { status: 413 });
  const body = new TextDecoder().decode(read.bytes);
  const result = await receiveWebhook(
    {
      event: request.headers.get("x-github-event"),
      signature: request.headers.get("x-hub-signature-256"),
      body,
      delivery: request.headers.get("x-github-delivery"),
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
  handlers: readonly WebhookHandler[] = webhookHandlers,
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
  const name = input.event ?? "";
  const parsed = handlers
    .filter((handler) => handler.events.includes(name))
    .map((handler) => handler.parse(name, payload));
  const work = parsed.flatMap((delivery) => ("ignored" in delivery ? [] : [delivery]));
  if (work.length === 0) {
    const first = parsed.find((delivery) => "ignored" in delivery);
    const ignored = first && "ignored" in first ? first.ignored : unhandled(name);
    return { status: 202, body: { ignored } };
  }

  const delivery = input.delivery ?? null;
  // The delivery id is not signed: a captured body sent again under a new id is the same
  // delivery, so the signed body is claimed too.
  const claimed = [delivery, bodyKey(name, input.body)].filter((key) => key !== null);
  const log = deps.deliveries;
  if (log) {
    for (const key of claimed) {
      if (!(await log.claim(key, name))) {
        return { status: 202, body: { ignored: "delivery already handled" } };
      }
    }
  }
  try {
    const linksOn = await enabledLinks(
      work.flatMap((item) => item.repositoryIds),
      deps,
    );
    const runs = work
      .map((item) => ({
        item,
        links: linksOn.filter((l) => item.repositoryIds.includes(l.repositoryId)),
      }))
      .filter((run) => run.links.length > 0 || run.item.always);
    if (runs.length === 0) {
      return { status: 202, body: { ignored: "no project takes this repository" } };
    }
    const body: DeliveryBody = { recorded: [], skipped: [] };
    for (const { item, links } of runs) {
      const { recorded = [], skipped = [], ...rest } = await item.handle({ delivery, links, deps });
      Object.assign(body, rest);
      body.recorded.push(...recorded);
      body.skipped.push(...skipped);
    }
    return { status: 202, body };
  } catch (error) {
    // A release that fails must not hide why the handler failed.
    if (log) for (const key of claimed) await log.release(key).catch(() => {});
    throw error;
  }
}

/** The links of these repositories whose project has the flag on. A failed flag read is off. */
async function enabledLinks(
  repositoryIds: readonly number[],
  deps: ReceiveDeps,
): Promise<RepositoryLink[]> {
  const on: RepositoryLink[] = [];
  for (const repositoryId of new Set(repositoryIds)) {
    for (const link of await deps.linksForRepository(repositoryId)) {
      const subject = { organizationId: link.organizationId, projectId: link.projectId };
      if (await deps.enabled(subject).catch(() => false)) on.push(link);
    }
  }
  return on;
}

/** The delivery log key of a signed body: its event and the SHA-256 of its bytes. */
function bodyKey(event: string, body: string): string {
  return `body:${createHash("sha256").update(`${event}\n${body}`).digest("hex")}`;
}

/** Why an event no handler takes is ignored. GitHub sends `ping` when a webhook is set up. */
function unhandled(name: string): string {
  return name === "ping" ? "ping" : `event ${name}`;
}
