import assert from "node:assert/strict";
import { test } from "node:test";
import { changeTraceProperty, type TracePropertyActionDeps } from "./actions";
import { indexAllowance } from "./limit";
import type { TraceProperty } from "./store";

function property(name: string, over: Partial<TraceProperty> = {}): TraceProperty {
  return {
    name,
    state: "detected",
    source: "user",
    column: null,
    firstSeenAt: new Date(0),
    lastSeenAt: new Date(0),
    seenCount: 1,
    indexedAt: null,
    ...over,
  };
}

/** The organization of a project whose edition allows `limit` indexed properties of its own. */
const organizationOf = (limit?: number) => ({
  id: "o",
  ...(limit === undefined ? {} : { limitOverrides: { maxIndexedPropertiesPerProject: limit } }),
});

function setup(
  over: Partial<TracePropertyActionDeps> = {},
  { limit, used = 0 }: { limit?: number; used?: number } = {},
) {
  const calls: unknown[][] = [];
  const store = new Map<string, TraceProperty>([
    ["app.plan", property("app.plan")],
    ["organization", property("organization", { state: "indexed", source: "standard" })],
    ["user", property("user", { state: "indexed", source: "standard", column: "end_user_id" })],
    ["app.old", property("app.old")],
  ]);
  const deps: TracePropertyActionDeps = {
    findProjectScope: async (id) => ({
      project: { id },
      organization: organizationOf(limit),
      role: "admin",
    }),
    isRestricted: async () => false,
    find: async (_projectId, name) => store.get(name) ?? null,
    allowance: async (_projectId, organization) => indexAllowance(organization, used),
    setState: async (projectId, name, state) => {
      calls.push(["setState", projectId, name, state]);
      const before = store.get(name)!;
      // As the store does: indexing sets indexedAt, stopping keeps it.
      const next = {
        ...before,
        state,
        indexedAt: state === "indexed" ? new Date(1) : before.indexedAt,
      };
      store.set(name, next);
      return next;
    },
    erase: async (projectId, name) => {
      calls.push(["erase", projectId, name]);
      return { spans: 3, traces: 1 };
    },
    fill: async (projectId, names) => {
      calls.push(["fill", projectId, names]);
    },
    observe: async () => {},
    ...over,
  };
  return { deps, calls };
}

test("a person indexes a detected key when the entitlement allows it, and the fill starts", async () => {
  const { deps, calls } = setup();
  const result = await changeTraceProperty("p", { action: "index", name: "app.plan" }, deps);
  assert.ok(result.ok);
  assert.equal(result.property.state, "indexed");
  assert.deepEqual(calls, [
    ["setState", "p", "app.plan", "indexed"],
    ["fill", "p", ["app.plan"]],
  ]);
});

const INDEX = { action: "index", name: "app.plan" } as const;

test("the open-source edition indexes 20 by default, and refuses the 21st with what to do", async () => {
  assert.equal((await changeTraceProperty("p", INDEX, setup({}, { used: 19 }).deps)).ok, true);
  const full = setup({}, { used: 20 });
  assert.deepEqual(await changeTraceProperty("p", INDEX, full.deps), {
    ok: false,
    reason: "limit",
    error:
      "This project indexes 20 trace properties of its own, and the limit is 20. Stop one to index another, or ask an admin of the deployment to raise MAX_INDEXED_PROPERTIES_PER_PROJECT.",
    action: null,
  });
  assert.deepEqual(full.calls, []);
});

test("the edition's limit is the only cap: of 30, the 30th indexes and the 31st is refused", async () => {
  const last = setup({}, { limit: 30, used: 29 });
  assert.equal((await changeTraceProperty("p", INDEX, last.deps)).ok, true);
  const full = setup({}, { limit: 30, used: 30 });
  const refused = await changeTraceProperty("p", INDEX, full.deps);
  assert.ok(!refused.ok && refused.reason === "limit");
  assert.match(refused.error, /indexes 30 trace properties of its own, and the limit is 30/);
  assert.deepEqual(full.calls, []);
});

test("a limit of 0 refuses the first one, with the notice and its action", async () => {
  const notice = { message: "Not here.", action: { label: "Ask", href: "/ask" } };
  const { deps, calls } = setup({ allowance: async () => ({ limit: 0, used: 0, notice }) });
  assert.deepEqual(await changeTraceProperty("p", INDEX, deps), {
    ok: false,
    reason: "limit",
    error: "Not here.",
    action: { label: "Ask", href: "/ask" },
  });
  assert.deepEqual(calls, []);
});

test("at the limit, a standard property is indexed again", async () => {
  const { deps, calls } = setup({}, { limit: 5, used: 5 });
  await changeTraceProperty("p", { action: "stop", name: "organization" }, deps);
  const result = await changeTraceProperty("p", { action: "index", name: "organization" }, deps);
  assert.ok(result.ok);
  assert.deepEqual(calls.at(-1), ["fill", "p", ["organization"]]);
});

test("with a limit of 0, a standard property turned off is indexed again", async () => {
  const { deps, calls } = setup({}, { limit: 0 });
  await changeTraceProperty("p", { action: "stop", name: "organization" }, deps);
  const result = await changeTraceProperty("p", { action: "index", name: "organization" }, deps);
  assert.ok(result.ok);
  assert.deepEqual(calls.at(-1), ["fill", "p", ["organization"]]);
});

test("stop, then erase; stop with erase; a column property cannot be stopped", async () => {
  const { deps, calls } = setup();
  await changeTraceProperty("p", { action: "index", name: "app.plan" }, deps);
  const indexed = await changeTraceProperty("p", { action: "erase", name: "app.plan" }, deps);
  assert.deepEqual(indexed, {
    ok: false,
    reason: "invalid",
    error: "Stop indexing app.plan before you erase its values.",
  });
  const stopped = await changeTraceProperty("p", { action: "stop", name: "app.plan" }, deps);
  assert.ok(stopped.ok && stopped.property.state === "detected" && stopped.erased === undefined);
  const erased = await changeTraceProperty("p", { action: "erase", name: "app.plan" }, deps);
  assert.ok(erased.ok);
  assert.deepEqual(erased.erased, { spans: 3, traces: 1 });
  // Its values are gone: it holds none any more.
  assert.equal(erased.property.indexedAt, null);
  calls.length = 0;
  await changeTraceProperty("p", { action: "index", name: "organization" }, deps);
  const both = await changeTraceProperty(
    "p",
    { action: "stop", name: "organization", erase: true },
    deps,
  );
  assert.ok(both.ok && both.erased?.traces === 1);
  assert.deepEqual(calls.slice(-2), [
    ["setState", "p", "organization", "detected"],
    ["erase", "p", "organization"],
  ]);
  const column = await changeTraceProperty("p", { action: "stop", name: "user" }, deps);
  assert.deepEqual(column, {
    ok: false,
    reason: "invalid",
    error: "user is a column of every trace: it is always kept and cannot be stopped.",
  });
});

test("a member, a stranger, the flag off, a support session and an unknown key change nothing", async () => {
  const refused: [Partial<TracePropertyActionDeps>, RegExp][] = [
    [
      {
        findProjectScope: async () => ({
          project: { id: "p" },
          organization: { id: "o" },
          role: "member",
        }),
      },
      /^Only organization admins/,
    ],
    [{ findProjectScope: async () => null }, /^Only organization admins/],
    [{ isRestricted: async () => true }, /^A support session/],
  ];
  for (const [over, error] of refused) {
    const { deps, calls } = setup(over);
    const result = await changeTraceProperty("p", { action: "index", name: "app.plan" }, deps);
    assert.ok(!result.ok && error.test(result.error), String(error));
    assert.deepEqual(calls, []);
  }
  const { deps } = setup();
  const unknown = await changeTraceProperty("p", { action: "index", name: "app.nope" }, deps);
  assert.deepEqual(unknown, {
    ok: false,
    reason: "not_found",
    error: "This project's traces carry no property app.nope.",
  });
  const invalid = await changeTraceProperty("p", { action: "index" }, deps);
  assert.ok(!invalid.ok && invalid.reason === "invalid");
});
