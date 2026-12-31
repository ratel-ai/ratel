import assert from "node:assert/strict";
import { test } from "node:test";
import type { OnboardingFacts as FlowFacts } from "@/lib/console/onboarding/flow/steps";
import type {
  EditionOnboardingStep,
  OnboardingFacts,
  OnboardingPlan,
  OnboardingPlanPort,
  OnboardingStepReading,
} from "@/lib/contracts/onboarding-plan";
import { EDITION_TIMEOUT_MS } from "./in-time";
import { SETUP_COMPLETE, SETUP_ESTABLISHED } from "./marks";
import {
  readBefore,
  readSetup,
  type SetupDeps,
  type SetupInput,
  setupCount,
  statusFlow,
  statusOrder,
} from "./setup";

const NOW = new Date("2026-12-29T12:00:00Z");
const ORG = { id: "o1", name: "Acme", slug: "acme" };
const INPUT: SetupInput = {
  project: {
    id: "p1",
    name: "support",
    createdAt: new Date("2026-12-29T11:50:00Z"),
    isDemo: false,
  },
  organization: ORG,
  member: { externalId: "ana", role: "admin" },
  restricted: false,
};
const NEW: FlowFacts = {
  name: "done",
  github: "todo",
  traces: "todo",
  dashboards: "todo",
  alert: "todo",
  scorer: "todo",
};

/** A project: its facts, its skips, and an edition when there is one. */
function project(
  given: {
    facts?: FlowFacts;
    skipped?: string[];
    hasRun?: boolean;
    port?: OnboardingPlanPort;
    githubDismissed?: boolean;
    /** This install has its GitHub App. */
    githubReady?: boolean;
    fix?: Awaited<ReturnType<SetupDeps["lastShippedFix"]>>;
  } = {},
  input: Partial<SetupInput> = {},
) {
  const skipped = new Set(given.skipped);
  const problems: string[] = [];
  let fixReads = 0;
  const deps: SetupDeps = {
    port: given.port,
    facts: async () => ({ ...NEW, ...given.facts }),
    skipped: async () => [...skipped],
    hasRun: async () => given.hasRun ?? given.facts?.traces === "done",
    firstRunWords: async () => null,
    githubDismissed: async () => given.githubDismissed ?? false,
    lastShippedFix: async () => {
      fixReads += 1;
      return given.fix ?? null;
    },
    complete: async () => {
      skipped.add(SETUP_COMPLETE);
    },
    report: (problem) => problems.push(problem),
    now: () => NOW,
  };
  return {
    skipped,
    problems,
    fixReads: () => fixReads,
    read: () => readSetup({ ...INPUT, ...input }, deps),
    before: (passed: string[] = [], { counts = true } = {}) =>
      readBefore({ ...INPUT, ...input, counts }, passed, {
        ...deps,
        githubReady: async () => given.githubReady ?? true,
      }),
  };
}

const step = (
  read: (facts: OnboardingFacts) => OnboardingStepReading["state"] = () => "todo",
  title = "Ours",
): EditionOnboardingStep => ({
  read: async (facts) => {
    const state = read(facts);
    return state === "hidden"
      ? { state }
      : { state, card: { topic: ["Setup"], title, text: "Words." } };
  },
});

const edit = (
  plan: (core: OnboardingPlan) => OnboardingPlan,
  steps: Record<string, EditionOnboardingStep> = {},
): OnboardingPlanPort => ({ plan, steps });
const item = (id: string, more: Partial<OnboardingPlan["cards"][number]> = {}) => ({
  id,
  places: ["cards"] as const,
  ...more,
});
const ids = (steps: readonly { id: string }[]) => steps.map(({ id }) => id);

test("the cards come one at a time, in the order of the core's list", async () => {
  const at = async (facts: FlowFacts) => {
    const { front, index, total } = await project({ facts }).read();
    return [front?.id, index, total];
  };
  assert.deepEqual(await at({}), ["github", 1, 4]);
  assert.deepEqual(
    await at({ github: "running" }),
    ["traces", 2, 4],
    "a linked repository is enough",
  );
  assert.deepEqual(await at({ github: "done", traces: "done" }), ["first_run", 3, 4]);
  const watch = { github: "done", traces: "done", dashboards: "done" } as const;
  assert.deepEqual(await at(watch), ["watch", 4, 4]);
});

test("the project is the first step of the count: 1 of N before it exists, then 2 of the same N", async () => {
  const same = async (
    given: Parameters<typeof project>[0],
    input: Partial<SetupInput> = {},
    facts: FlowFacts = {},
  ) => {
    const { step, index, total, states } = await project(given, input).before();
    assert.equal(step.id, "name");
    const next = setupCount(await project({ ...given, facts }, input).read());
    assert.deepEqual([index, next.index], [1, 2]);
    assert.deepEqual([states.length, next.states.length, next.total], [total, total, total]);
    assert.equal(next.states[0], "done");
    return total;
  };
  assert.equal(await same({}), 5);
  assert.equal(await same({ githubReady: false }, {}, { github: undefined }), 4, "no GitHub App");
  assert.equal(await same({ githubDismissed: true }), 4);
  assert.equal(await same({}, { restricted: true }), 4);
  const member = { member: { externalId: "ben", role: "member" as const } };
  assert.equal(await same({}, member), 4, "only an admin links a repository");
  const port = edit(
    ({ before, cards }) => ({
      before,
      cards: [...cards, item("our.team"), item("our.gone"), item("our.next", { role: "extra" })],
    }),
    { "our.team": step(), "our.gone": step(() => "hidden"), "our.next": step() },
  );
  assert.equal(await same({ port }), 6, "a card of the edition that applies, and no extra one");
});

test("a card of the edition that gives no answer before the project is counted, with no report", async () => {
  const port = edit(({ before, cards }) => ({ before, cards: [...cards, item("ours")] }), {
    ours: {
      read: async () => {
        throw new Error("it needs a project");
      },
    },
  });
  const p = project({ port });
  assert.equal((await p.before()).total, 6);
  assert.deepEqual(p.problems, []);
});

test("a card that is too slow before the project is counted and reported", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const port = edit(({ before, cards }) => ({ before, cards: [...cards, item("ours")] }), {
    ours: { read: () => new Promise(() => {}) },
  });
  const p = project({ port });
  const reading = p.before();
  await Promise.resolve();
  t.mock.timers.tick(EDITION_TIMEOUT_MS);
  assert.equal((await reading).total, 6);
  assert.equal(p.problems.length, 1);
  assert.match(p.problems.join(), /ours gave no answer in time/);
});

test("a look that shows no count asks no card before the project", async () => {
  let asked = 0;
  const port = edit(({ before, cards }) => ({ before, cards: [...cards, item("ours")] }), {
    ours: step(() => {
      asked += 1;
      return "todo";
    }),
  });
  const { step: shown, index, total } = await project({ port }).before([], { counts: false });
  assert.deepEqual([shown.id, index, total, asked], ["name", 1, 1, 0]);
  await project({ port }).before();
  assert.equal(asked, 1);
});

test("a card that does not apply is not in the count", async () => {
  const noApp = await project({ facts: { github: undefined } }).read();
  assert.deepEqual([noApp.front?.id, noApp.total], ["traces", 3]);
  const member = { member: { externalId: "ben", role: "member" as const } };
  assert.equal((await project({}, member).read()).total, 3, "only an admin links a repository");
  assert.equal((await project({}, { restricted: true }).read()).total, 3);
  assert.equal((await project({ githubDismissed: true }).read()).total, 3);
  assert.equal((await project({}, { member: null }).read()).total, 4, "a key reads it as an admin");
});

test("a skip settles a card, and one signal is enough to watch", async () => {
  const later = { github: "done", traces: "done", dashboards: "todo" } as const;
  assert.equal(
    (await project({ facts: later, skipped: ["dashboards"] }).read()).front?.id,
    "watch",
  );
  assert.equal((await project({ skipped: ["github"] }).read()).front?.id, "traces");
  const half = await project({ facts: later, skipped: ["dashboards", "alert"] }).read();
  assert.equal(half.front?.id, "watch", "the scorer is still to answer");
  const scored = await project({
    facts: { ...later, scorer: "done" },
    skipped: ["dashboards"],
  }).read();
  assert.equal(scored.front, null);
});

test("with the traces skipped, the cards that need a run wait for one: the way to send it stays", async () => {
  const waiting = await project({ skipped: ["github", "traces"] }).read();
  assert.deepEqual([waiting.front?.id, waiting.over, waiting.total], ["traces", false, 4]);
  const arrived = await project({ facts: { traces: "done" }, skipped: ["github"] }).read();
  assert.equal(arrived.front?.id, "first_run");
});

test("a setup that is complete never comes back", async () => {
  const facts: FlowFacts = { github: "done", traces: "done", dashboards: "done", alert: "done" };
  const p = project({ facts });
  assert.equal((await p.read()).over, true);
  assert.ok(p.skipped.has(SETUP_COMPLETE));
  facts.dashboards = "todo";
  facts.alert = "todo";
  const after = await project({ facts, skipped: [...p.skipped] }).read();
  assert.deepEqual([after.front, after.total, after.over], [null, 0, true]);
});

test("a member who cannot link GitHub ends the setup for themselves, not for an admin", async () => {
  const facts: FlowFacts = { traces: "done", dashboards: "done", alert: "done" };
  const p = project({ facts }, { member: { externalId: "ben", role: "member" } });
  assert.equal((await p.read()).over, true);
  assert.deepEqual([...p.skipped], []);
  assert.equal((await project({ facts }).read()).front?.id, "github");
});

test("a project that had runs before the cards, and a sample project, have no setup", async () => {
  const old = await project({ facts: { traces: "done" }, skipped: [SETUP_ESTABLISHED] }).read();
  assert.deepEqual([old.front, old.over], [null, true]);
  const sample = await project({}, { project: { ...INPUT.project, isDemo: true } }).read();
  assert.deepEqual([sample.front, sample.total], [null, 0]);
});

/* What an edition can do, each with no change in the core. */

test("an edition changes the order", async () => {
  const port = edit(({ before, cards: [github, traces, ...rest] }) => ({
    before,
    cards: [traces, github, ...rest].flatMap((step) => step ?? []),
  }));
  const setup = await project({ port }).read();
  assert.deepEqual(ids(setup.cards), ["traces", "github", "first_run", "watch"]);
  assert.equal(setup.front?.id, "traces");
});

test("an edition removes a step, adds its own and replaces one", async () => {
  const seen: OnboardingFacts[] = [];
  const port = edit(
    ({ before, cards }) => ({
      before,
      cards: [item("our.team"), ...cards.filter(({ id }) => id !== "watch")],
    }),
    {
      "our.team": step((facts) => {
        seen.push(facts);
        return facts.member?.role === "admin" ? "todo" : "hidden";
      }),
      github: step(() => "todo", "Our GitHub"),
    },
  );
  const setup = await project({ port }).read();
  assert.deepEqual(ids(setup.cards), ["our.team", "github", "traces", "first_run"]);
  assert.deepEqual([setup.front?.id, setup.front?.words.title], ["our.team", "Ours"]);
  assert.equal(setup.cards[1]?.words.title, "Our GitHub");
  assert.deepEqual(
    [seen[0]?.project?.id, seen[0]?.hasRun, seen[0]?.minutesSinceCreation],
    ["p1", false, 10],
  );
  const skipped = await project({ port, skipped: ["our.team", "github"] }).read();
  assert.equal(skipped.front?.id, "traces", "its steps are skipped as the core's are");
  const ben = { member: { externalId: "ben", role: "member" as const } };
  assert.equal((await project({ port }, ben).read()).total, 3, "hidden: not in the count");
});

test("an edition moves a step before the project, when the step supports it", async () => {
  const both = item("our.role", { places: ["before", "cards"] });
  const steps = { "our.role": step() };
  const card = edit(({ before, cards }) => ({ before, cards: [both, ...cards] }), steps);
  assert.equal((await project({ port: card }).read()).front?.id, "our.role");
  assert.equal((await project({ port: card }).before()).step.id, "name");
  const early = edit(({ before, cards }) => ({ before: [both, ...before], cards }), steps);
  const first = await project({ port: early }).before();
  assert.deepEqual([first.step.id, first.index, first.total], ["our.role", 1, 6]);
  const next = await project({ port: early }).before(["our.role"]);
  assert.deepEqual([next.step.id, next.index], ["name", 2], "put off on this visit");
  assert.equal((await project({ port: early }).read()).front?.id, "github");
  const { index, total, states } = setupCount(await project({ port: early }).read());
  assert.deepEqual([next.total, index, total], [6, 3, 6], "the count goes on after the project");
  assert.deepEqual(states.slice(0, 3), ["done", "done", "todo"]);
});

test("an edition adds a help card: it opens from the card that it helps", async () => {
  const port = edit(
    ({ before, cards }) => ({
      before,
      cards: [...cards, item("our.help", { role: "help", helps: "traces" })],
    }),
    { "our.help": step() },
  );
  const traces = await project({ port, skipped: ["github"] }).read();
  assert.deepEqual([traces.front?.id, traces.help?.id, traces.total], ["traces", "our.help", 4]);
  assert.equal((await project({ port }).read()).help, null, "only on its card");
  const refused = await project({ port, skipped: ["github", "our.help"] }).read();
  assert.equal(refused.help, null);
});

test("an edition adds a card out of the count, also after the setup, from the facts it is lent", async () => {
  const port = edit(
    ({ before, cards }) => ({
      before,
      cards: [...cards, item("our.next", { role: "extra" }), item("our.again", { role: "extra" })],
    }),
    {
      "our.next": {
        read: async (facts) => {
          const fix = await facts.lastShippedFix();
          return fix && facts.hasRun && (facts.minutesSinceCreation ?? 0) >= 5
            ? { state: "todo", card: { topic: ["Fix"], title: fix.title, text: "Held." } }
            : { state: "hidden" };
        },
      },
      "our.again": {
        read: async (facts) => {
          await facts.lastShippedFix();
          return { state: "hidden" };
        },
      },
    },
  );
  const fix = { id: "f1", title: "Refund rule", shippedAt: NOW.toISOString(), measured: null };
  const p = project({ port, fix, hasRun: true, skipped: [SETUP_COMPLETE] });
  const setup = await p.read();
  assert.deepEqual([setup.front, setup.total], [null, 0]);
  assert.deepEqual(
    setup.extras.map(({ words }) => words.title),
    ["Refund rule"],
  );
  assert.equal(p.fixReads(), 1, "one read for all the steps");
  assert.deepEqual((await project({ port, hasRun: true }).read()).extras, []);
  const gone = project({ port, fix, hasRun: true, skipped: [SETUP_COMPLETE, "our.next"] });
  assert.deepEqual((await gone.read()).extras, []);
});

test("a wrong plan is reported, and the core's own is used", async () => {
  const wrong: [string, OnboardingPlanPort][] = [
    ["unknown", edit(({ before, cards }) => ({ before, cards: [...cards, item("nope")] }))],
    ["two times", edit(({ before, cards }) => ({ before, cards: [...cards, ...cards] }))],
    [
      "cannot be in",
      edit(({ before, cards }) => ({
        before: [...cards.slice(0, 1), ...before],
        cards: cards.slice(1),
      })),
    ],
    ["no way to make a project", edit(({ cards }) => ({ before: [], cards }))],
    [
      "helps no card",
      edit(
        ({ before, cards }) => ({
          before,
          cards: [...cards, item("h", { role: "help", helps: "x" })],
        }),
        { h: step() },
      ),
    ],
    ["no list", edit(() => ({}) as OnboardingPlan)],
    [
      "threw",
      edit(() => {
        throw new Error("boom");
      }),
    ],
  ];
  for (const [reason, port] of wrong) {
    const p = project({ port });
    assert.deepEqual(
      ids((await p.read()).cards),
      ["github", "traces", "first_run", "watch"],
      reason,
    );
    assert.match(p.problems.join(), new RegExp(reason));
    assert.equal((await p.before()).step.id, "name");
  }
});

test("a step of the edition that fails is left out, and the setup goes on", async () => {
  const broken: EditionOnboardingStep = {
    read: async () => {
      throw new Error("no database");
    },
  };
  const port = edit(({ before, cards }) => ({ before, cards: [item("ours"), ...cards] }), {
    ours: broken,
  });
  const p = project({ port });
  assert.equal((await p.read()).front?.id, "github");
  assert.match(p.problems.join(), /ours is left out: no database/);
});

test("onboarding_status follows the plan, then lists the steps that no card has", async () => {
  const core = {
    before: [item("name")],
    cards: ["github", "traces", "first_run", "watch"].map((id) => item(id)),
  };
  assert.deepEqual(statusOrder(core), [
    "name",
    "github",
    "traces",
    "dashboards",
    "alert",
    "scorer",
    "sample",
    "backfill",
    "slack",
    "sandbox",
    "evals",
  ]);
  const ours = {
    ...core,
    cards: [item("our.team"), item("traces"), item("our.help", { role: "help" })],
  };
  assert.deepEqual(statusOrder(ours).slice(0, 4), ["name", "our.team", "traces", "sample"]);
});

test("an agent reads the edition's steps in their place, and the state that they give", async () => {
  const port = edit(({ before, cards }) => ({ before, cards: [item("our.team"), ...cards] }), {
    "our.team": step(() => "todo", "Your team"),
    github: step(() => "done", "Our GitHub"),
  });
  const setup = await project({ port }).read();
  const flow = {
    steps: [
      { id: "name", state: "done" as const },
      { id: "github", state: "todo" as const },
      { id: "traces", state: "todo" as const },
    ],
  };
  const merged = statusFlow(flow, setup, ["name", "our.team", "github", "traces"]);
  assert.deepEqual(
    merged.steps.map(({ id, state, words }) => [id, state, words?.title]),
    [
      ["name", "done", undefined],
      ["our.team", "todo", "Your team"],
      ["github", "done", "Our GitHub"],
      ["traces", "todo", undefined],
    ],
  );
  assert.deepEqual([merged.next, merged.complete], ["our.team", false]);
});

test("a step that cannot be read does not complete the setup: it comes back", async () => {
  let down = true;
  const ours: EditionOnboardingStep = {
    read: async (facts) => {
      if (down) throw new Error("no database");
      return step(() => "todo").read(facts);
    },
  };
  const port = edit(({ before, cards }) => ({ before, cards: [...cards, item("ours")] }), { ours });
  const p = project({
    port,
    hasRun: true,
    facts: { github: "done", traces: "done", dashboards: "done", alert: "done" },
  });
  const first = await p.read();
  assert.deepEqual([first.front, first.over], [null, false]);
  down = false;
  assert.equal((await p.read()).front?.id, "ours");
});

test("an end that a member reaches is kept, once an admin put GitHub off", async () => {
  const facts = { traces: "done", dashboards: "done", alert: "done" } as const;
  const member = { member: { externalId: "ben", role: "member" as const } };
  const p = project({ hasRun: true, facts, skipped: ["github"] }, member);
  assert.equal((await p.read()).over, true);
  assert.ok(p.skipped.has(SETUP_COMPLETE));
});

test("a plan without GitHub waits for no admin: the end that a member reaches is kept", async () => {
  const facts = { traces: "done", dashboards: "done", alert: "done" } as const;
  const port = edit(({ before, cards }) => ({
    before,
    cards: cards.filter(({ id }) => id !== "github"),
  }));
  const p = project(
    { hasRun: true, facts, port },
    { member: { externalId: "ben", role: "member" } },
  );
  assert.equal((await p.read()).over, true);
  assert.ok(p.skipped.has(SETUP_COMPLETE));
});

test("one admin's no to GitHub does not end the setup of the others", async () => {
  const facts = { traces: "done", dashboards: "done", alert: "done" } as const;
  const p = project({ hasRun: true, facts, githubDismissed: true });
  assert.equal((await p.read()).over, true, "for them it is over");
  assert.ok(!p.skipped.has(SETUP_COMPLETE), "and it is not kept for the project");
});
