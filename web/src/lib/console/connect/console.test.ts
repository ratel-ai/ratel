import assert from "node:assert/strict";
import { test } from "node:test";
import { presetScopes } from "@/lib/platform/api-keys/scopes";
import { SUPPORT_SESSION_RESTRICTED_MESSAGE } from "@/lib/platform/support-session-policy";
import { CONNECT_CODE_PATTERN, hashConnectSecret } from "./codes";
import {
  type ConnectConsoleDeps,
  createProjectAndApproveDevice,
  decideConnectDevice,
  mintConnectCode,
  readPendingDevice,
} from "./console";
import { initialProjectChoice, NEW_PROJECT } from "./project-choice";
import type { ConnectGrant, NewConnectGrant } from "./schema";

const NOW = new Date("2026-12-10T12:00:00Z");
const PROJECT = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Shop agent",
  organizationId: "22222222-2222-4222-8222-222222222222",
};

const DEVICE: ConnectGrant = {
  id: "d1",
  kind: "device",
  secretHash: "h",
  userCode: "WDJB-MJHT",
  projectId: null,
  client: "ratel-cli",
  host: "build-box",
  requestedFrom: "203.0.113.9",
  createdBy: null,
  createdAt: NOW,
  expiresAt: new Date(NOW.getTime() + 900_000),
  status: "pending",
  decidedBy: null,
  decidedAt: null,
  usedAt: null,
  usedFrom: null,
  apiKeyId: null,
  scopes: null,
};

function deps(over: Partial<ConnectConsoleDeps> = {}) {
  const inserted: NewConnectGrant[] = [];
  const decisions: unknown[] = [];
  const d: ConnectConsoleDeps = {
    now: () => NOW,
    findScope: async (id) => (id === PROJECT.id ? { project: PROJECT, userId: "user_1" } : null),
    currentUserId: async () => "user_1",
    actingAs: async () => null,
    enabledFor: async () => true,
    keyCreationRefusal: async () => null,
    insert: async (input) => {
      inserted.push(input);
      return { ...DEVICE, ...input } as ConnectGrant;
    },
    findPendingDevice: async (userCode) => (userCode === "WDJB-MJHT" ? DEVICE : null),
    decideDevice: async (id, decision) => {
      decisions.push([id, decision]);
      return { ...DEVICE, ...decision } as ConnectGrant;
    },
    ...over,
  };
  return { d, inserted, decisions };
}

test("a code is minted for the project and only its hash is stored", async () => {
  const { d, inserted } = deps();
  const result = await mintConnectCode(PROJECT.id, d);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.match(result.code, CONNECT_CODE_PATTERN);
  assert.equal(result.expiresAt, "2026-12-10T12:15:00.000Z");
  assert.deepEqual(inserted, [
    {
      kind: "code",
      secretHash: hashConnectSecret(result.code),
      projectId: PROJECT.id,
      createdBy: "user_1",
      createdAt: NOW,
      expiresAt: new Date("2026-12-10T12:15:00Z"),
      scopes: [...presetScopes("ingest")],
    },
  ]);
  assert.ok(!JSON.stringify(inserted).includes(result.code));
});

test("a code minted to push sandboxes keeps the push scopes for its key", async () => {
  const { d, inserted } = deps();
  const result = await mintConnectCode(PROJECT.id, d, { sandboxes: true });
  assert.equal(result.ok, true);
  assert.deepEqual(inserted[0]?.scopes, [
    ...presetScopes("ingest"),
    "sandboxes:read",
    "sandboxes:write",
  ]);
});

test("no code without the project, the switch, a key allowance, or in a support session", async () => {
  const cases: [Partial<ConnectConsoleDeps>, string | RegExp][] = [
    [{ findScope: async () => null }, "Project not found."],
    [{ enabledFor: async () => false }, /not available/],
    [{ keyCreationRefusal: async () => "New keys later." }, "New keys later."],
    [{ actingAs: async () => ({ readOnly: false }) }, SUPPORT_SESSION_RESTRICTED_MESSAGE],
  ];
  for (const [over, error] of cases) {
    const { d, inserted } = deps(over);
    const result = await mintConnectCode(PROJECT.id, d);
    assert.equal(result.ok, false);
    if (!result.ok) {
      if (typeof error === "string") assert.equal(result.error, error);
      else assert.match(result.error, error);
    }
    assert.equal(inserted.length, 0);
  }
});

test("the page reads a pending device by its user code, typed loosely", async () => {
  const { d } = deps();
  assert.deepEqual(await readPendingDevice("wdjb mjht", d), {
    userCode: "WDJB-MJHT",
    client: "ratel-cli",
    host: "build-box",
    requestedFrom: "203.0.113.9",
    requestedAt: NOW.toISOString(),
    expiresAt: "2026-12-10T12:15:00.000Z",
  });
  assert.equal(await readPendingDevice("BCDF-GHJK", d), null);
  assert.equal(await readPendingDevice("nope", d), null);
});

test("approving binds the device to a project the person can reach; denying needs no project", async () => {
  const { d, decisions } = deps();
  assert.deepEqual(
    await decideConnectDevice(
      { userCode: "WDJB-MJHT", decision: "approve", projectId: PROJECT.id },
      d,
    ),
    { ok: true, decision: "approved", projectId: PROJECT.id, projectName: "Shop agent" },
  );
  assert.deepEqual(await decideConnectDevice({ userCode: "wdjb-mjht", decision: "deny" }, d), {
    ok: true,
    decision: "denied",
  });
  assert.deepEqual(decisions, [
    ["d1", { status: "approved", projectId: PROJECT.id, decidedBy: "user_1" }],
    ["d1", { status: "denied", decidedBy: "user_1" }],
  ]);
});

test("no approval for a project out of reach, a device not waiting, or in a support session", async () => {
  const other = await decideConnectDevice(
    {
      userCode: "WDJB-MJHT",
      decision: "approve",
      projectId: "33333333-3333-4333-8333-333333333333",
    },
    deps().d,
  );
  assert.deepEqual(other, { ok: false, error: "Project not found." });
  const gone = await decideConnectDevice(
    { userCode: "BCDF-GHJK", decision: "approve", projectId: PROJECT.id },
    deps().d,
  );
  assert.equal(gone.ok, false);
  const raced = await decideConnectDevice(
    { userCode: "WDJB-MJHT", decision: "approve", projectId: PROJECT.id },
    deps({ decideDevice: async () => null }).d,
  );
  assert.equal(raced.ok, false);
  const support = await decideConnectDevice(
    { userCode: "WDJB-MJHT", decision: "deny" },
    deps({ actingAs: async () => ({}) }).d,
  );
  assert.deepEqual(support, { ok: false, error: SUPPORT_SESSION_RESTRICTED_MESSAGE });
  const off = await decideConnectDevice(
    { userCode: "WDJB-MJHT", decision: "approve", projectId: PROJECT.id },
    deps({ enabledFor: async () => false }).d,
  );
  assert.equal(off.ok, false);
});

test("a new project is made and the device approved for it in one step", async () => {
  const made: unknown[] = [];
  const { d, decisions } = deps();
  const result = await createProjectAndApproveDevice(
    { userCode: "wdjb-mjht", name: "Shop agent", organizationId: PROJECT.organizationId },
    {
      ...d,
      organizationEnabled: async (id) => id === PROJECT.organizationId,
      createProject: async (input) => {
        made.push(input);
        return { ok: true, id: PROJECT.id };
      },
    },
  );
  assert.deepEqual(result, {
    ok: true,
    decision: "approved",
    projectId: PROJECT.id,
    projectName: "Shop agent",
  });
  assert.deepEqual(made, [{ name: "Shop agent", organizationId: PROJECT.organizationId }]);
  assert.deepEqual(decisions, [
    ["d1", { status: "approved", projectId: PROJECT.id, decidedBy: "user_1" }],
  ]);
});

test("no project is made for a device not waiting, an organization that is off, or a support session", async () => {
  const made: unknown[] = [];
  const base = {
    ...deps().d,
    organizationEnabled: async () => true,
    createProject: async (input: { name: string; organizationId: string }) => {
      made.push(input);
      return { ok: true as const, id: PROJECT.id };
    },
  };
  const input = { userCode: "WDJB-MJHT", name: "Shop agent", organizationId: "org" };
  const gone = await createProjectAndApproveDevice({ ...input, userCode: "BCDF-GHJK" }, base);
  assert.equal(gone.ok, false);
  const off = await createProjectAndApproveDevice(input, {
    ...base,
    organizationEnabled: async () => false,
  });
  assert.equal(off.ok, false);
  const support = await createProjectAndApproveDevice(input, {
    ...base,
    actingAs: async () => ({}),
  });
  assert.deepEqual(support, { ok: false, error: SUPPORT_SESSION_RESTRICTED_MESSAGE });
  const refused = await createProjectAndApproveDevice(input, {
    ...base,
    createProject: async () => ({ ok: false, error: "Name is too long (max 60 characters)." }),
  });
  assert.deepEqual(refused, { ok: false, error: "Name is too long (max 60 characters)." });
  assert.deepEqual(made, []);
});

test("/connect preselects the linked project, else a new one for a suggested name or no own project", () => {
  const own = { id: "own" };
  const sample = { id: "sample", sample: true };
  const choice = (over: Partial<Parameters<typeof initialProjectChoice>[0]>) =>
    initialProjectChoice({
      projects: [sample, own],
      initialProjectId: null,
      suggestedName: "",
      organizationCount: 1,
      ...over,
    });
  assert.equal(choice({ initialProjectId: "own", suggestedName: "shop" }), "own");
  assert.equal(choice({ suggestedName: "shop" }), NEW_PROJECT, "a new repo gets a new project");
  assert.equal(choice({ suggestedName: "  " }), "own");
  assert.equal(choice({ initialProjectId: "gone" }), "own");
  assert.equal(choice({ projects: [sample] }), NEW_PROJECT);
  assert.equal(choice({ suggestedName: "shop", organizationCount: 0 }), "own");
  assert.equal(choice({ projects: [sample], organizationCount: 0 }), "sample");
  assert.equal(choice({ projects: [], organizationCount: 0 }), "");
});
