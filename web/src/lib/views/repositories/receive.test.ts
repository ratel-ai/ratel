import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { type WebhookHandler, webhookHandlers } from "./handlers";
import { handleWebhook, type ReceiveDeps, receiveWebhook } from "./receive";
import type { CommitInput, RepositoryLink } from "./store";

const SECRET = "test-webhook-secret";
const SHA = "a".repeat(40);
const ON = "11111111-1111-4111-8111-111111111111";
const OFF = "33333333-3333-4333-8333-333333333333";
const ORG = "22222222-2222-4222-8222-222222222222";

const link = (projectId: string, over: Partial<RepositoryLink> = {}): RepositoryLink => ({
  projectId,
  organizationId: ORG,
  provider: "github",
  repositoryId: 4242,
  fullName: "acme/support-agent",
  installationId: 77,
  defaultBranch: "main",
  versionBranches: [],
  pullRequests: true,
  configPath: "ratel.yaml",
  ciApiKeyId: null,
  setupPullRequestUrl: null,
  setupWorkflows: [],
  linkedBy: "user_1",
  linkedAt: new Date("2026-11-27T10:00:00Z"),
  ...over,
});

const pushBody = (branch = "main") =>
  JSON.stringify({
    ref: `refs/heads/${branch}`,
    before: "b".repeat(40),
    after: SHA,
    repository: { id: 4242, full_name: "acme/support-agent" },
    installation: { id: 77 },
    head_commit: { id: SHA, message: "Refund once", author: { username: "octo" } },
  });

const sign = (body: string) => `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

function fakes(links: RepositoryLink[], on: string[] = [ON]) {
  const recorded: CommitInput[] = [];
  const asked: FlagSubject[] = [];
  const deps: ReceiveDeps = {
    secret: SECRET,
    offForAll: () => false,
    linksForRepository: async (id) => links.filter((l) => l.repositoryId === id),
    enabled: async (subject) => {
      asked.push(subject);
      return on.includes(subject.projectId ?? "");
    },
    recordCommit: async (input) => {
      recorded.push(input);
      return { id: `commit-${recorded.length}`, created: true };
    },
  };
  return { deps, recorded, asked };
}

const deliver = (deps: ReceiveDeps, body: string, event = "push", signature = sign(body)) =>
  receiveWebhook({ event, signature, body }, deps);

test("without a webhook secret the route does not exist", async () => {
  const { deps, recorded } = fakes([link(ON)]);
  const result = await deliver({ ...deps, secret: undefined }, pushBody());
  assert.equal(result.status, 404);
  assert.equal(recorded.length, 0);
});

const request = (body: string, headers: Record<string, string> = {}) =>
  new Request("http://ratel.test/api/v1/github/webhook", {
    method: "POST",
    headers: { "x-github-event": "push", "x-hub-signature-256": sign(body), ...headers },
    body,
  });

test("with the flag off for every organization the route does not exist, the body unread", async () => {
  const { deps, recorded } = fakes([link(ON)]);
  const req = request(pushBody());
  const response = await handleWebhook(req, { ...deps, offForAll: () => true });
  assert.equal(response.status, 404);
  assert.equal(req.bodyUsed, false);
  assert.equal(recorded.length, 0);
});

test("a delivery over the size cap is refused with 413, by its content-length or its body", async () => {
  const { deps, recorded } = fakes([link(ON)]);
  const body = pushBody();
  const declared = request(body, { "content-length": "999999999" });
  const byHeader = await handleWebhook(declared, deps);
  assert.equal(byHeader.status, 413);
  assert.equal(declared.bodyUsed, false);
  const byBody = await handleWebhook(request(body), { ...deps, maxBytes: body.length - 1 });
  assert.equal(byBody.status, 413);
  assert.equal(recorded.length, 0);
});

test("a chunked delivery with no content-length stops being read at the cap (A1-2)", async () => {
  const { deps, recorded } = fakes([link(ON)]);
  const chunk = new Uint8Array(64 * 1024);
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += chunk.byteLength;
      if (pulled > 4 * 1024 * 1024) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const req = new Request("http://ratel.test/api/v1/github/webhook", {
    method: "POST",
    headers: { "x-github-event": "push", "x-hub-signature-256": "sha256=00" },
    body: stream,
    duplex: "half",
  } as RequestInit);

  const response = await handleWebhook(req, { ...deps, maxBytes: 256 * 1024 });

  assert.equal(response.status, 413);
  assert.ok(pulled <= 512 * 1024, `pulled ${pulled} bytes`);
  assert.equal(recorded.length, 0);
});

test("a signed delivery through the route is recorded", async () => {
  const { deps, recorded } = fakes([link(ON)]);
  const response = await handleWebhook(request(pushBody()), deps);
  assert.equal(response.status, 202);
  assert.equal(recorded.length, 1);
});

test("a delivery GitHub did not sign is refused before it is read", async () => {
  const { deps, recorded, asked } = fakes([link(ON)]);
  const result = await deliver(deps, pushBody(), "push", "sha256=00");
  assert.equal(result.status, 401);
  assert.equal(recorded.length, 0);
  assert.equal(asked.length, 0);
});

test("a signed body that is not JSON is a bad request", async () => {
  const { deps } = fakes([link(ON)]);
  assert.equal((await deliver(deps, "{not json")).status, 400);
});

test("a push to the default branch is queued for each project with the flag on", async () => {
  const { deps, recorded, asked } = fakes([link(ON), link(OFF)]);
  const result = await deliver(deps, pushBody());
  assert.equal(result.status, 202);
  assert.deepEqual(result.body, {
    recorded: [{ projectId: ON, commitId: "commit-1", status: "queued", created: true }],
    skipped: [],
  });
  assert.deepEqual(
    recorded.map((c) => [c.projectId, c.sha, c.baseSha, c.branch, c.status, c.title]),
    [[ON, SHA, "b".repeat(40), "main", "queued", "Refund once"]],
  );
  assert.deepEqual(asked, [
    { organizationId: ORG, projectId: ON },
    { organizationId: ORG, projectId: OFF },
  ]);
});

test("with the flag off everywhere, a linked repository reads as an unlinked one", async () => {
  const off = fakes([link(OFF)]);
  const unlinked = fakes([]);
  const a = await deliver(off.deps, pushBody());
  const b = await deliver(unlinked.deps, pushBody());
  assert.deepEqual(a, b);
  assert.deepEqual(a, { status: 202, body: { ignored: "no project takes this repository" } });
  assert.equal(off.recorded.length, 0);
});

test("a branch that makes no versions is skipped, with why, and not recorded", async () => {
  const { deps, recorded } = fakes([link(ON)]);
  const result = await deliver(deps, pushBody("wip/try"));
  assert.deepEqual(result.body, {
    recorded: [],
    skipped: [{ projectId: ON, reason: "branch wip/try makes no versions" }],
  });
  assert.equal(recorded.length, 0);
});

test("a fork's pull request is skipped and not recorded", async () => {
  const { deps, recorded } = fakes([link(ON)]);
  const body = JSON.stringify({
    action: "opened",
    number: 12,
    repository: { id: 4242, full_name: "acme/support-agent" },
    installation: { id: 77 },
    pull_request: {
      title: "Refund once",
      user: { login: "stranger" },
      head: { sha: SHA, ref: "patch-1", repo: { id: 9999 } },
      base: { sha: "b".repeat(40), ref: "main", repo: { id: 4242 } },
    },
  });
  const result = await deliver(deps, body, "pull_request");
  assert.deepEqual(result.body, {
    recorded: [],
    skipped: [{ projectId: ON, reason: "pull requests from forks are ignored" }],
  });
  assert.equal(recorded.length, 0);
});

test("events that name no commit are acknowledged and ignored", async () => {
  const { deps, recorded } = fakes([link(ON)]);
  const result = await deliver(deps, JSON.stringify({ zen: "hi" }), "ping");
  assert.deepEqual(result, { status: 202, body: { ignored: "ping" } });
  assert.equal(recorded.length, 0);
});

test("a flag read that fails counts as off", async () => {
  const { deps, recorded } = fakes([link(ON)]);
  const result = await deliver(
    {
      ...deps,
      enabled: async () => {
        throw new Error("flag service down");
      },
    },
    pushBody(),
  );
  assert.deepEqual(result.body, { ignored: "no project takes this repository" });
  assert.equal(recorded.length, 0);
});

/** An in-memory delivery log, as the route's `github_deliveries` table keeps it. */
function deliveryLog() {
  const handled = new Set<string>();
  return {
    handled,
    claim: async (delivery: string) => {
      if (handled.has(delivery)) return false;
      handled.add(delivery);
      return true;
    },
    release: async (delivery: string) => {
      handled.delete(delivery);
    },
  };
}

test("a second delivery with the same id does nothing", async () => {
  const { deps, recorded } = fakes([link(ON)]);
  const withLog = { ...deps, deliveries: deliveryLog() };
  const headers = { "x-github-delivery": "delivery-1" };

  const first = await handleWebhook(request(pushBody(), headers), withLog);
  const second = await handleWebhook(request(pushBody(), headers), withLog);
  const otherBody = pushBody().replace("Refund once", "Refund twice");
  const other = await handleWebhook(request(otherBody, { "x-github-delivery": "2" }), withLog);

  assert.equal(first.status, 202);
  assert.deepEqual(await second.json(), { ignored: "delivery already handled" });
  assert.equal(other.status, 202);
  assert.equal(recorded.length, 2);
});

test("the same signed body sent again with a new delivery id does nothing (A1-3)", async () => {
  const { deps, recorded } = fakes([link(ON)]);
  const withLog = { ...deps, deliveries: deliveryLog() };

  const first = await handleWebhook(request(pushBody(), { "x-github-delivery": "a" }), withLog);
  const replay = await handleWebhook(request(pushBody(), { "x-github-delivery": "b" }), withLog);
  const noId = await handleWebhook(request(pushBody()), withLog);

  assert.equal(first.status, 202);
  assert.deepEqual(await replay.json(), { ignored: "delivery already handled" });
  assert.deepEqual(await noId.json(), { ignored: "delivery already handled" });
  assert.equal(recorded.length, 1);
});

test("a delivery whose handling fails is released, so GitHub's redelivery runs", async () => {
  const { deps } = fakes([link(ON)]);
  const log = deliveryLog();
  const failing = {
    ...deps,
    deliveries: log,
    recordCommit: async () => {
      throw new Error("db down");
    },
  };
  const body = pushBody();
  const input = { event: "push", signature: sign(body), body, delivery: "delivery-9" };

  await assert.rejects(receiveWebhook(input, failing), /db down/);
  assert.equal(log.handled.has("delivery-9"), false);
  const retried = await receiveWebhook(input, { ...deps, deliveries: log });
  assert.equal(retried.status, 202);
  assert.ok("recorded" in retried.body);
});

test("a registered handler gets the flag-on links of its event and adds its own keys", async () => {
  const { deps, recorded } = fakes([link(ON), link(OFF)]);
  const seen: string[] = [];
  const handler: WebhookHandler = {
    events: ["installation_repositories"],
    parse: (_event, payload) => ({
      repositoryIds: [(payload as { id: number }).id],
      handle: async ({ links }) => {
        seen.push(...links.map((l) => l.projectId));
        return { unlinked: links.length };
      },
    }),
  };
  const body = JSON.stringify({ id: 4242 });
  const input = { event: "installation_repositories", signature: sign(body), body };

  const result = await receiveWebhook(input, deps, [...webhookHandlers, handler]);

  assert.deepEqual(result, { status: 202, body: { recorded: [], skipped: [], unlinked: 1 } });
  assert.deepEqual(seen, [ON]);
  assert.equal(recorded.length, 0);
});

test("a release that fails does not hide the handler's error", async () => {
  const { deps } = fakes([link(ON)]);
  const failing = {
    ...deps,
    deliveries: {
      claim: async () => true,
      release: async () => {
        throw new Error("release down");
      },
    },
    recordCommit: async () => {
      throw new Error("db down");
    },
  };
  const body = pushBody();
  await assert.rejects(
    receiveWebhook({ event: "push", signature: sign(body), body, delivery: "d-1" }, failing),
    /db down/,
  );
});
