import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { buildRegistry } from "@/lib/mcp/registry";
import { FakeGitHubApp } from "@/lib/views/repositories/github/fake";
import type { ProjectRepositoryRow } from "@/lib/views/repositories/schema";
import type { LinkInput } from "@/lib/views/repositories/store";
import { type RepositoryOperationDeps, repositoryOperations } from "./repositories";

/**
 * The linked repository tools through dispatch, with an in-memory store and the fake App: the
 * same list, link and unlink as Settings > Repositories, behind the same flag.
 */
const PROJECT = "11111111-1111-4111-8111-111111111111";
const AGENT = "99999999-9999-4999-8999-999999999999";
const BUILD = "88888888-8888-4888-8888-888888888888";
const NO_BUILDER = "77777777-7777-4777-8777-777777777777";
/** A person signed in through a browser: a DM can be for them. */
const PERSON: McpAuthContext = {
  kind: "oauth",
  externalUserId: "user_ana",
  userId: "u-1",
  memberships: [
    {
      organizationId: "org-1",
      role: "admin",
      organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
    },
  ],
};
const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

function fakes(keysActAsAdmin = true) {
  const app = new FakeGitHubApp()
    .addRepository(77, {
      id: 4242,
      fullName: "acme/support-agent",
      defaultBranch: "main",
      private: true,
      commits: {},
    })
    .addRepository(77, {
      id: 5151,
      fullName: "acme/tools",
      defaultBranch: "trunk",
      private: false,
      commits: {},
    });
  const rows: ProjectRepositoryRow[] = [];
  const events: string[] = [];
  const agents = [
    {
      id: AGENT,
      repositoryId: 4242,
      model: "gpt-5.1" as string | null,
      sandboxPath: "simulated",
      imageSource: null,
      status: "active",
    },
  ];
  const queued: number[] = [];
  const checkCalls: unknown[] = [];
  const started: string[] = [];
  const notified: unknown[] = [];
  const callers: Array<string | null> = [];
  const eventCalls: unknown[] = [];
  const commitCalls: unknown[] = [];
  /** The installations the organization connected. */
  const connected = [77];
  const deps: RepositoryOperationDeps = {
    keysActAsAdmin: async () => keysActAsAdmin,
    connection: {
      organizationOf: async (projectId) => (projectId === PROJECT ? "org-1" : null),
      disconnect: async (organizationId, installationId) => {
        if (organizationId !== "org-1" || !connected.includes(installationId)) {
          return { ok: false, reason: "not_found" };
        }
        if (rows.some((row) => row.installationId === installationId)) {
          return { ok: false, reason: "linked", projects: ["ratel-app-staging"] };
        }
        connected.splice(connected.indexOf(installationId), 1);
        return { ok: true };
      },
    },
    codeAgents: {
      list: async (_projectId, repositoryId) => ({
        agents: agents.filter(
          (agent) => repositoryId === undefined || agent.repositoryId === repositoryId,
        ) as never,
        agentKeys: ["support"],
      }),
      update: async (_projectId, codeAgentId, patch) => {
        const agent = agents.find((candidate) => candidate.id === codeAgentId);
        if (!agent) return null;
        if (patch.model !== undefined) agent.model = patch.model;
        return { changed: Object.keys(patch) };
      },
      redetect: async (_projectId, repositoryId) => {
        if (repositoryId !== 4242) return null;
        queued.push(repositoryId);
        return { jobId: "job-1" };
      },
    },
    checks: {
      list: async (_projectId, options) => {
        checkCalls.push(options);
        return [
          {
            id: "check-1",
            repositoryId: 4242,
            pullRequest: 12,
            headSha: "a".repeat(40),
            baseSha: "b".repeat(40),
            state: "done",
            reason: null,
            evals: [{ id: "e1", name: "Refunds", reasons: ["touches refund_order"] }],
            untestedTools: [],
            runs: [],
            beforeVersionId: null,
            afterVersionId: null,
            commentId: 7,
            createdAt: "2026-11-30T10:00:00.000Z",
          },
        ];
      },
    },
    events: {
      list: async (_projectId, filter) => {
        eventCalls.push(filter);
        return [
          {
            id: "event-1",
            repositoryId: 4242,
            type: "deployment_status",
            action: "created",
            sha: "c".repeat(40),
            branch: "main",
            pullRequest: null,
            actorLogin: "deploy-bot",
            environment: "production",
            conclusion: "success",
            occurredAt: "2026-11-30T10:25:00.000Z",
            codeAgentIds: [],
            summary: { repository: "acme/support-agent", deploymentId: 501 },
          },
        ];
      },
    },
    commits: {
      get: async (projectId, input) => {
        commitCalls.push({ projectId, ...input });
        if (!"a".repeat(40).startsWith(input.sha)) return null;
        return {
          repositoryId: 4242,
          repository: "acme/support-agent",
          sha: "a".repeat(40),
          base: "b".repeat(40),
          branch: "main",
          message: "Route refunds",
          commits: 1,
          actor: "octo",
          occurredAt: "2026-11-30T10:00:00.000Z",
          files: [{ path: "agent.py", status: "modified", patch: "@@ -1 +1 @@" }],
          filesTruncated: false,
        };
      },
    },
    builds: {
      list: async () => [
        {
          codeAgentId: AGENT,
          name: "support",
          folder: "agents/support",
          sandboxPath: "simulated",
          latest: null,
          active: null,
          tools: [{ name: "lookup_order", source: "recorded", exampleCount: 12 }],
        },
      ],
      channels: async () => [{ id: "C0000007" }],
      setNotify: async (_projectId, buildId, notify, by) => {
        callers.push(by);
        if (buildId !== BUILD) return false;
        notified.push(notify);
        return true;
      },
      start: async (_projectId, codeAgentId, notify, by) => {
        callers.push(by);
        if (codeAgentId === NO_BUILDER) return { ok: false, reason: "builder_unavailable" };
        if (codeAgentId !== AGENT) return { ok: false, reason: "not_simulated" };
        started.push(codeAgentId);
        notified.push(notify);
        return {
          ok: true,
          build: {
            id: "build-1",
            commitSha: "a".repeat(40),
            trigger: "manual",
            pullRequest: null,
            state: "waiting_for_traces",
            phase: null,
            reason: null,
            reasonText:
              "The build starts when 20 traces of this agent arrived: 3 so far, 17 more needed.",
            spendUsd: 0,
            faithfulness: null,
            log: null,
            sandboxVersionId: null,
            createdAt: "2026-11-30T10:00:00.000Z",
            finishedAt: null,
          },
        };
      },
    },
    trackServerEvent: (async (event: string) => {
      events.push(event);
    }) as never,
    // The setup tools have their own tests (repository-setup.test.ts).
    setup: {
      status: async () => {
        throw new Error("not in these tests");
      },
      deps: () => {
        throw new Error("not in these tests");
      },
    },
    links: () => ({
      app,
      installations: async () =>
        connected.map((installationId) => ({
          organizationId: "org-1",
          installationId,
          account: "acme",
          repositoryIds: [4242, 5151],
          pushRepositoryIds: [4242, 5151],
          grantedBy: "u",
          grantedAt: new Date(),
        })),
      links: async (projectId) => rows.filter((row) => row.projectId === projectId),
      link: async (input: LinkInput) => {
        rows.push({
          provider: "github",
          versionBranches: [],
          pullRequests: true,
          configPath: "ratel.yaml",
          linkedAt: new Date("2026-11-30T10:00:00Z"),
          ...input,
        } as ProjectRepositoryRow);
        return true;
      },
      unlink: async (projectId, repositoryId) => {
        const index = rows.findIndex(
          (r) => r.projectId === projectId && r.repositoryId === repositoryId,
        );
        if (index < 0) return false;
        rows.splice(index, 1);
        return true;
      },
    }),
  };
  const call = (id: string, params: Record<string, unknown> = {}, caller: McpAuthContext = auth) =>
    dispatchOperation(
      id,
      { projectId: PROJECT, ...params },
      {
        contentOptIn: async () => true,
        registry: buildRegistry(repositoryOperations(deps)),
        auth: caller,
      },
    );
  return {
    call,
    deps,
    callers,
    rows,
    events,
    agents,
    queued,
    checkCalls,
    started,
    eventCalls,
    commitCalls,
    notified,
  };
}

test("repository_link links 2 repositories, and repository_list shows them with installation and branch", async () => {
  const { call, events } = fakes();
  assert.equal((await call("repository_link", { repositoryId: 4242 })).ok, true);
  assert.equal((await call("repository_link", { repositoryId: 5151 })).ok, true);

  const listed = await call("repository_list");

  assert.ok(listed.ok);
  const data = (listed as { data: { linked: unknown[]; available: unknown[] } }).data;
  assert.deepEqual(
    data.linked.map((l) => {
      const { fullName, installationId, defaultBranch } = l as Record<string, unknown>;
      return { fullName, installationId, defaultBranch };
    }),
    [
      { fullName: "acme/support-agent", installationId: 77, defaultBranch: "main" },
      { fullName: "acme/tools", installationId: 77, defaultBranch: "trunk" },
    ],
  );
  assert.deepEqual(data.available, []);
  assert.deepEqual(events, ["feature.repositories.linked", "feature.repositories.linked"]);
  // The text names each repository's branch, and promises a build only where Ratel builds.
  const { hint } = listed as { hint: string };
  assert.match(hint, /acme\/support-agent builds main, its default branch\./);
  assert.match(hint, /acme\/tools: Ratel finds agents on trunk, its default branch\./);
  assert.doesNotMatch(hint, /acme\/tools builds/);
});

test("repository_unlink removes a link, and a second unlink is not found", async () => {
  const { call, rows } = fakes();
  await call("repository_link", { repositoryId: 4242 });
  assert.equal((await call("repository_unlink", { repositoryId: 4242 })).ok, true);
  assert.equal(rows.length, 0);
  const again = await call("repository_unlink", { repositoryId: 4242 });
  assert.deepEqual([again.ok, (again as { error?: string }).error], [false, "not_found"]);
});

test("only an organization admin links or unlinks a repository", async () => {
  const { call, rows } = fakes();
  // A key with less than full access acts as a member; the full key acts as an admin here.
  const member: McpAuthContext = { ...auth, scopes: ["repositories:write"] } as McpAuthContext;
  const refused = await call("repository_link", { repositoryId: 4242 }, member);
  assert.deepEqual([refused.ok, (refused as { error?: string }).error], [false, "forbidden"]);
  assert.equal(rows.length, 0, "a member's link writes nothing");

  assert.equal((await call("repository_link", { repositoryId: 4242 })).ok, true);
  const unlink = await call("repository_unlink", { repositoryId: 4242 }, member);
  assert.deepEqual([unlink.ok, (unlink as { error?: string }).error], [false, "forbidden"]);
  assert.equal(rows.length, 1, "a member's unlink removes nothing");
});

test("a full-access project key is refused for link and unlink where keys are no admins (ADR-0027)", async () => {
  const { call, rows } = fakes(false);
  for (const id of ["repository_link", "repository_unlink"]) {
    const refused = await call(id, { repositoryId: 4242 });
    assert.deepEqual([refused.ok, (refused as { error?: string }).error], [false, "forbidden"], id);
  }
  assert.equal(rows.length, 0, "a key's link writes nothing");
});

test("repository_disconnect_installation refuses while a project links through it, then disconnects it from the organization", async () => {
  const { call, events } = fakes();
  await call("repository_link", { repositoryId: 4242 });
  const refused = await call("repository_disconnect_installation", { installationId: 77 });
  assert.deepEqual([refused.ok, (refused as { error?: string }).error], [false, "conflict"]);
  assert.match((refused as { message: string }).message, /ratel-app-staging/);

  await call("repository_unlink", { repositoryId: 4242 });
  const done = await call("repository_disconnect_installation", { installationId: 77 });
  assert.equal(done.ok, true);
  assert.ok(events.includes("feature.repositories.installation_disconnected"));
  const listed = await call("repository_list");
  assert.deepEqual((listed as { data: { installations: unknown[] } }).data.installations, []);
  const again = await call("repository_disconnect_installation", { installationId: 77 });
  assert.deepEqual([again.ok, (again as { error?: string }).error], [false, "not_found"]);
});

test("only an organization admin disconnects an installation", async () => {
  const { call } = fakes();
  const member: McpAuthContext = { ...auth, scopes: ["repositories:write"] } as McpAuthContext;
  const refused = await call("repository_disconnect_installation", { installationId: 77 }, member);
  assert.deepEqual([refused.ok, (refused as { error?: string }).error], [false, "forbidden"]);
});

test("a repository outside the project's installations is not found", async () => {
  const { call, rows } = fakes();
  const result = await call("repository_link", { repositoryId: 999 });
  assert.deepEqual([result.ok, (result as { error?: string }).error], [false, "not_found"]);
  assert.equal(rows.length, 0);
});

test("code_agent_list, code_agent_update and code_agent_redetect read, correct and detect again", async () => {
  const { call, agents, events, queued } = fakes();
  const listed = await call("code_agent_list", { repositoryId: 4242 });
  assert.ok(listed.ok);
  assert.equal((listed as { data: { agents: unknown[] } }).data.agents.length, 1);

  const updated = await call("code_agent_update", {
    codeAgentId: AGENT,
    changes: { model: "gpt-5-mini", agentKey: "support" },
  });
  assert.deepEqual((updated as { data: unknown }).data, {
    codeAgentId: AGENT,
    changed: ["model", "agentKey"],
  });
  assert.equal(agents[0].model, "gpt-5-mini");

  const redetected = await call("code_agent_redetect", { repositoryId: 4242 });
  assert.deepEqual((redetected as { data: unknown }).data, { repositoryId: 4242, jobId: "job-1" });
  assert.deepEqual(queued, [4242]);
  assert.deepEqual(events, [
    "feature.repositories.code_agent_corrected",
    "feature.repositories.code_agents_redetected",
  ]);
});

test("a correction of an unknown agent or a field it does not take is refused", async () => {
  const { call } = fakes();
  const missing = await call("code_agent_update", {
    codeAgentId: "88888888-8888-4888-8888-888888888888",
    changes: { model: "x" },
  });
  assert.deepEqual([missing.ok, (missing as { error?: string }).error], [false, "not_found"]);
  const unknown = await call("code_agent_update", {
    codeAgentId: AGENT,
    changes: { status: "detected" },
  });
  assert.equal(unknown.ok, false);
  const unlinked = await call("code_agent_redetect", { repositoryId: 1 });
  assert.deepEqual([unlinked.ok, (unlinked as { error?: string }).error], [false, "not_found"]);
});

test("pull_request_check_list lists the checks of a repository, at most 50", async () => {
  const { call, checkCalls } = fakes();
  const listed = await call("pull_request_check_list", { repositoryId: 4242, limit: 5 });
  assert.ok(listed.ok);
  const { checks } = (listed as { data: { checks: Array<{ pullRequest: number }> } }).data;
  assert.deepEqual(
    checks.map((one) => one.pullRequest),
    [12],
  );
  assert.deepEqual(checkCalls, [{ repositoryId: 4242, limit: 5 }]);
  const tooMany = await call("pull_request_check_list", { limit: 51 });
  assert.equal(tooMany.ok, false);
});

test("github_event_list passes its filters to the read port and returns the events", async () => {
  const { call, eventCalls } = fakes();
  const listed = await call("github_event_list", {
    types: ["deployment_status", "push"],
    since: "2026-11-30T09:00:00Z",
    until: "2026-11-30T11:00:00.000+00:00",
    codeAgentId: AGENT,
    sha: "cccccccc",
    repositoryId: 4242,
    limit: 10,
  });
  assert.ok(listed.ok);
  const { events } = (listed as { data: { events: Array<{ conclusion: string }> } }).data;
  assert.deepEqual(
    events.map((event) => event.conclusion),
    ["success"],
  );
  assert.deepEqual(eventCalls, [
    {
      types: ["deployment_status", "push"],
      since: new Date("2026-11-30T09:00:00Z"),
      until: new Date("2026-11-30T11:00:00Z"),
      codeAgent: AGENT,
      sha: "cccccccc",
      repositoryId: 4242,
      limit: 10,
    },
  ]);
  for (const bad of [
    { types: ["issues"] },
    { sha: "abc" },
    { limit: 501 },
    { since: "yesterday" },
  ]) {
    assert.equal((await call("github_event_list", bad)).ok, false, JSON.stringify(bad));
  }
});

test("github_commit_get returns a commit's message and changed files; an unknown sha is not found", async () => {
  const { call, commitCalls } = fakes();
  const got = await call("github_commit_get", { sha: "aaaaaaa", repositoryId: 4242 });
  assert.ok(got.ok);
  const data = (got as { data: { message: string; files: Array<{ path: string }> } }).data;
  assert.equal(data.message, "Route refunds");
  assert.deepEqual(
    data.files.map((file) => file.path),
    ["agent.py"],
  );
  assert.deepEqual(commitCalls, [{ projectId: PROJECT, sha: "aaaaaaa", repositoryId: 4242 }]);
  const missing = await call("github_commit_get", { sha: "c".repeat(40) });
  assert.equal(missing.ok, false);
  assert.equal((missing as { error?: string }).error, "not_found");
  assert.equal((await call("github_commit_get", { sha: "abc" })).ok, false);
});

test("sandbox_build_list shows the simulated agents and sandbox_build_start builds one again", async () => {
  const { call, events, started } = fakes();
  const listed = await call("sandbox_build_list");
  assert.ok(listed.ok);
  const agents = (listed as { data: { agents: Array<{ tools: unknown[] }> } }).data.agents;
  assert.deepEqual(agents[0]?.tools, [
    { name: "lookup_order", source: "recorded", exampleCount: 12 },
  ]);

  const build = await call("sandbox_build_start", { codeAgentId: AGENT });
  assert.equal(
    (build as { data: { build: { state: string } } }).data.build.state,
    "waiting_for_traces",
  );
  assert.deepEqual(started, [AGENT]);
  assert.deepEqual(events, ["feature.repositories.sandbox_build_started"]);

  const unknown = await call("sandbox_build_start", {
    codeAgentId: "00000000-0000-4000-8000-000000000099",
  });
  assert.equal(unknown.ok, false);
});

test("sandbox_build_list with no simulated agent names the tool that sets the sandbox path", async () => {
  const { call, deps } = fakes();
  deps.builds.list = async () => [];
  const listed = await call("sandbox_build_list");
  assert.ok(listed.ok);
  const { hint } = listed as { hint: string };
  assert.match(hint, /repository_set_sandbox_path/);
  assert.doesNotMatch(hint, /code_agent_update/);
});

test("sandbox_build_start without a builder is refused with builder_unavailable", async () => {
  const { call, events } = fakes();
  const refused = await call("sandbox_build_start", { codeAgentId: NO_BUILDER });
  assert.equal(refused.ok, false);
  assert.equal((refused as { error: string }).error, "unavailable");
  assert.equal((refused as { reason?: string }).reason, "builder_unavailable");
  assert.match((refused as { message: string }).message, /part of Ratel Cloud/);
  assert.deepEqual(events, []);
});

test("sandbox_build_start keeps a Slack choice: a channel for a key, a DM only for a person", async () => {
  const { call, notified } = fakes();
  const channel = await call("sandbox_build_start", {
    codeAgentId: AGENT,
    notify: { kind: "channel", channelId: "C0000007" },
  });
  assert.equal(channel.ok, true);
  const refused = await call("sandbox_build_start", { codeAgentId: AGENT, notify: { kind: "dm" } });
  assert.equal(refused.ok, false);
  const dm = await call(
    "sandbox_build_start",
    { codeAgentId: AGENT, notify: { kind: "dm" } },
    PERSON,
  );
  assert.equal(dm.ok, true, JSON.stringify(dm));
  await call("sandbox_build_start", { codeAgentId: AGENT });
  assert.deepEqual(notified, [
    { kind: "channel", channelId: "C0000007" },
    { kind: "dm", userId: "user_ana" },
    null,
  ]);
});

test("sandbox_build_set_notify changes the choice of a build whose message is not sent", async () => {
  const { call, notified, events } = fakes();
  const set = await call("sandbox_build_set_notify", {
    buildId: BUILD,
    notify: { kind: "channel", channelId: "C0000007" },
  });
  assert.equal(set.ok, true);
  assert.equal((await call("sandbox_build_set_notify", { buildId: BUILD, notify: null })).ok, true);
  const bad = await call("sandbox_build_set_notify", {
    buildId: BUILD,
    notify: { kind: "channel", channelId: "not-a-channel" },
  });
  assert.equal(bad.ok, false);
  const unlisted = await call("sandbox_build_set_notify", {
    buildId: BUILD,
    notify: { kind: "channel", channelId: "C0000099" },
  });
  assert.equal(unlisted.ok, false, "a channel the app does not list is refused");
  const sent = await call("sandbox_build_set_notify", {
    buildId: "77777777-7777-4777-8777-777777777777",
    notify: null,
  });
  assert.equal(sent.ok, false);
  assert.deepEqual(notified, [{ kind: "channel", channelId: "C0000007" }, null]);
  assert.deepEqual(events, [
    "feature.repositories.sandbox_build_notify_set",
    "feature.repositories.sandbox_build_notify_set",
  ]);
});

test("sandbox_build_set_notify and sandbox_build_start pass the person who asks, null for a key", async () => {
  const { call, callers } = fakes();
  await call("sandbox_build_set_notify", { buildId: BUILD, notify: null }, PERSON);
  await call("sandbox_build_set_notify", { buildId: BUILD, notify: null });
  await call("sandbox_build_start", { codeAgentId: AGENT }, PERSON);
  await call("sandbox_build_start", { codeAgentId: AGENT });
  assert.deepEqual(callers, ["user_ana", null, "user_ana", null]);
});
