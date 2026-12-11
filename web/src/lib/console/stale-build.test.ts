import assert from "node:assert/strict";
import { test } from "node:test";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import {
  isStaleBuildError,
  RELOAD_WINDOW_MS,
  recoverFromStaleBuild,
  STALE_BUILD_MESSAGE,
  type StaleBuildRecoveryDeps,
  staleBuildKind,
  unknownActionError,
} from "@/lib/console/stale-build";

test("a server action the server does not know is a stale build", () => {
  assert.equal(
    isStaleBuildError(
      new UnrecognizedActionError('Server Action "00271ec1" was not found on the server.'),
    ),
    true,
  );
});

test("other failures are not a stale build", () => {
  for (const error of [
    new Error("boom"),
    new TypeError("Failed to fetch"),
    undefined,
    null,
    "Server Action not found",
    { name: "ChunkLoadError" },
  ]) {
    assert.equal(isStaleBuildError(error), false, String(error));
  }
});

test("the stale build message tells the user to reload", () => {
  assert.equal(STALE_BUILD_MESSAGE, "A new version of Ratel is available. Reload the page.");
});

test("a chunk of an older build that the server no longer has is a stale build", () => {
  const chunk = new Error(
    "Failed to load chunk /_next/static/chunks/1fyug0ill98gu.js?dpl=pf-old from module 964893",
  );
  chunk.name = "ChunkLoadError";
  const cases: [unknown, string][] = [
    [chunk, "chunk"],
    // Turbopack's message, when the name was lost on the way (a re-thrown copy).
    [new Error("Failed to load chunk /_next/static/chunks/a.js from module 1"), "chunk"],
    // webpack's message.
    [
      new Error("Loading chunk 123 failed.\n(error: https://x/_next/static/chunks/123.js)"),
      "chunk",
    ],
    // A failed import() in Chrome, Firefox and Safari.
    [new TypeError("Failed to fetch dynamically imported module: https://x/a.js"), "chunk"],
    [new TypeError("error loading dynamically imported module: https://x/a.js"), "chunk"],
    [new TypeError("Importing a module script failed."), "chunk"],
    [new UnrecognizedActionError('Server Action "404d44" was not found on the server.'), "action"],
    // The same, when the class was lost (a serialized or re-thrown error).
    [new Error('Server Action "404d44" was not found on the server. \nRead more: …'), "action"],
  ];
  for (const [error, kind] of cases) {
    assert.equal(staleBuildKind(error), kind, String(error));
    assert.equal(isStaleBuildError(error), true, String(error));
  }
  assert.equal(staleBuildKind(new Error("boom")), null);
});

test("a stale build reloads the page once and reports it as a handled event", () => {
  const fake = fakeDeps({ now: 1_000_000 });
  const reloaded = recoverFromStaleBuild(chunkError(), "boundary", fake.deps);
  assert.equal(reloaded, true);
  assert.equal(fake.reloads, 1);
  assert.deepEqual(fake.events, [
    {
      event: "stale_build_reload",
      properties: {
        kind: "chunk",
        source: "boundary",
        pathname: "/project/p1/explore",
        message: "Failed to load chunk /_next/static/chunks/a.js from module 1",
      },
    },
  ]);
});

test("a second stale build inside the window does not reload again", () => {
  const fake = fakeDeps({ now: 1_000_000 });
  recoverFromStaleBuild(chunkError(), "boundary", fake.deps);
  fake.deps.page.reloading = false; // the reload happened: a new page
  fake.now = 1_000_000 + RELOAD_WINDOW_MS - 1;
  const reloaded = recoverFromStaleBuild(actionError(), "unhandled", fake.deps);
  assert.equal(reloaded, false);
  assert.equal(fake.reloads, 1);
  assert.equal(fake.events[1]?.event, "stale_build_reload_skipped");
  assert.equal(fake.events[1]?.properties.reason, "recent_reload");
  assert.equal(fake.events[1]?.properties.kind, "action");
});

test("while the page reloads, more stale-build errors of the same page are silent", () => {
  // One unknown action is seen twice: by its response and by its unhandled rejection.
  const fake = fakeDeps({ now: 1_000_000 });
  recoverFromStaleBuild(actionError(), "caught", fake.deps);
  assert.equal(recoverFromStaleBuild(actionError(), "unhandled", fake.deps), true);
  assert.equal(fake.reloads, 1);
  assert.equal(fake.events.length, 1);
});

test("a stale build after the window reloads again", () => {
  const fake = fakeDeps({ now: 1_000_000 });
  recoverFromStaleBuild(chunkError(), "boundary", fake.deps);
  fake.deps.page.reloading = false;
  fake.now = 1_000_000 + RELOAD_WINDOW_MS;
  assert.equal(recoverFromStaleBuild(chunkError(), "boundary", fake.deps), true);
  assert.equal(fake.reloads, 2);
});

test("without session storage the page never reloads by itself", () => {
  const fake = fakeDeps({ now: 1_000_000 });
  fake.deps.storage = () => {
    throw new Error("SecurityError: storage is disabled");
  };
  assert.equal(recoverFromStaleBuild(chunkError(), "boundary", fake.deps), false);
  assert.equal(fake.reloads, 0);
  assert.equal(fake.events[0]?.properties.reason, "no_storage");
});

test("a marker that is not a number is ignored", () => {
  const fake = fakeDeps({ now: 1_000_000 });
  fake.store.set("ratel:stale-build-reload", "garbage");
  assert.equal(recoverFromStaleBuild(chunkError(), "boundary", fake.deps), true);
});

test("a marker from the future (a changed clock) does not block a reload forever", () => {
  const fake = fakeDeps({ now: 1_000_000 });
  fake.store.set("ratel:stale-build-reload", String(1_000_000 + 10 * RELOAD_WINDOW_MS));
  assert.equal(recoverFromStaleBuild(chunkError(), "boundary", fake.deps), true);
});

test("an error that is not a stale build is left alone", () => {
  const fake = fakeDeps({ now: 1_000_000 });
  assert.equal(recoverFromStaleBuild(new Error("boom"), "boundary", fake.deps), false);
  assert.equal(fake.reloads, 0);
  assert.deepEqual(fake.events, []);
});

test("a response that says the server action is unknown gives a stale-build error", () => {
  // Next answers an action id it does not know with this header, before any component sees it:
  // a component that catches the failure ("The numbers could not be read") still gets a reload.
  const error = unknownActionError(
    new Headers({ "next-action": "404d44" }),
    new Headers({ "x-nextjs-action-not-found": "1" }),
  );
  assert.equal(staleBuildKind(error), "action");
  assert.match(String(error?.message), /Server Action "404d44"/);
  assert.equal(
    staleBuildKind(
      unknownActionError(undefined, new Headers({ "x-nextjs-action-not-found": "1" })),
    ),
    "action",
  );
  assert.equal(unknownActionError(undefined, new Headers()), null);
  assert.equal(
    unknownActionError(undefined, new Headers({ "x-nextjs-action-not-found": "0" })),
    null,
  );
});

function chunkError(): Error {
  const error = new Error("Failed to load chunk /_next/static/chunks/a.js from module 1");
  error.name = "ChunkLoadError";
  return error;
}

function actionError(): Error {
  return new UnrecognizedActionError('Server Action "404d44" was not found on the server.');
}

type TrackedEvent = { event: string; properties: Record<string, unknown> };

type FakeDeps = {
  now: number;
  reloads: number;
  events: TrackedEvent[];
  store: Map<string, string>;
  deps: StaleBuildRecoveryDeps;
};

function fakeDeps({ now }: { now: number }): FakeDeps {
  const store = new Map<string, string>();
  const page = { reloading: false };
  const state: FakeDeps = {
    now,
    reloads: 0,
    events: [] as TrackedEvent[],
    store,
    deps: {
      storage: () => ({
        getItem: (key) => store.get(key) ?? null,
        setItem: (key, value) => void store.set(key, value),
      }),
      page,
      now: () => state.now,
      pathname: () => "/project/p1/explore",
      reload: () => {
        state.reloads += 1;
      },
      track: (event, properties) => void state.events.push({ event, properties }),
    },
  };
  return state;
}
