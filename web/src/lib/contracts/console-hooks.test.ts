import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { installClientAnalytics } from "./client-analytics";
import {
  type BeforeCreateProjectInput,
  CONSOLE_HOOK_TIMEOUT_MS,
  hasConsoleHook,
  installConsoleHooks,
  runConsoleHook,
  subscribeConsoleHooks,
} from "./console-hooks";

const INPUT: BeforeCreateProjectInput = {
  organization: { id: "org_1", slug: "acme" },
  projectsInUse: 1,
  projectLimit: 1,
  atLimit: true,
};

afterEach(() => {
  installConsoleHooks({})();
  installClientAnalytics(null);
  mock.timers.reset();
});

function reports(): unknown[] {
  const seen: unknown[] = [];
  installClientAnalytics({
    track() {},
    captureException: (error) => seen.push((error as Error).message),
  });
  return seen;
}

test("with no hook the core continues", async () => {
  assert.equal(await runConsoleHook("beforeCreateProject", INPUT), "continue");
  installConsoleHooks({ beforeOpenHistory: () => "handled" });
  assert.equal(await runConsoleHook("beforeCreateProject", INPUT), "continue");
});

test("a hook gets the input, and its answer comes back", async () => {
  const seen: unknown[] = [];
  installConsoleHooks({
    beforeCreateProject: async (input) => {
      seen.push(input);
      return "handled" as const;
    },
  });
  assert.equal(await runConsoleHook("beforeCreateProject", INPUT), "handled");
  assert.deepEqual(seen, [INPUT]);
});

test("a hook that throws or rejects is reported, and the core continues", async () => {
  const seen = reports();
  installConsoleHooks({
    beforeCreateProject: () => {
      throw new Error("thrown");
    },
    beforeOpenHistory: () => Promise.reject(new Error("rejected")),
  });
  assert.equal(await runConsoleHook("beforeCreateProject", INPUT), "continue");
  assert.equal(
    await runConsoleHook("beforeOpenHistory", {
      organization: INPUT.organization,
      project: { id: "p" },
      historyDays: 14,
      range: { since: "", until: "" },
    }),
    "continue",
  );
  assert.deepEqual(seen, ["thrown", "rejected"]);
});

test("an error report that throws does not stop the core", async () => {
  installClientAnalytics({
    track() {},
    captureException() {
      throw new Error("report");
    },
  });
  installConsoleHooks({ beforeCreateProject: () => Promise.reject(new Error("hook")) });
  assert.equal(await runConsoleHook("beforeCreateProject", INPUT), "continue");
});

test("a hook that never answers is reported after one second, and the core continues", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const seen = reports();
  installConsoleHooks({ beforeCreateProject: () => new Promise(() => {}) });
  const answer = runConsoleHook("beforeCreateProject", INPUT);
  mock.timers.tick(CONSOLE_HOOK_TIMEOUT_MS);
  assert.equal(await answer, "continue");
  assert.equal(seen.length, 1);
});

test("a hook that only listens can take its time, and its error is reported", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const seen = reports();
  const { projectsInUse: _, projectLimit: __, atLimit: ___, ...where } = INPUT;
  const input = {
    ...where,
    project: { id: "p" },
    cap: "user" as const,
    resetsAt: null,
    ask: "Why?",
  };
  installConsoleHooks({ onAgentBudgetReached: () => new Promise(() => {}) });
  assert.equal(await runConsoleHook("onAgentBudgetReached", input), "continue");
  mock.timers.tick(CONSOLE_HOOK_TIMEOUT_MS * 2);
  assert.deepEqual(seen, []);
  installConsoleHooks({ onAgentBudgetReached: () => Promise.reject(new Error("late")) });
  await runConsoleHook("onAgentBudgetReached", input);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, ["late"]);
});

test("the last install wins, and an old remover leaves it in place", () => {
  const changes: boolean[] = [];
  const stop = subscribeConsoleHooks(() => changes.push(hasConsoleHook("beforeCreateProject")));
  const hooks = { beforeCreateProject: () => "handled" as const };
  const removeFirst = installConsoleHooks(hooks);
  const removeSecond = installConsoleHooks(hooks);
  removeFirst();
  assert.equal(hasConsoleHook("beforeCreateProject"), true);
  removeSecond();
  assert.equal(hasConsoleHook("beforeCreateProject"), false);
  stop();
  installConsoleHooks(hooks);
  assert.deepEqual(changes, [true, true, false]);
});
