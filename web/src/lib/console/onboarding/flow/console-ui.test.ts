import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OnboardingChecklist } from "@/components/console/onboarding/flow/OnboardingChecklist";
import { StepActions } from "@/components/console/onboarding/flow/StepActions";
import { STEP_PANELS, type StepPanelProps } from "@/components/console/onboarding/flow/steps";
import { AlertPicker } from "@/components/console/onboarding/flow/steps/alert-picker";
import { DashboardPicker } from "@/components/console/onboarding/flow/steps/dashboard-picker";
import { EvalPicker } from "@/components/console/onboarding/flow/steps/eval-picker";
import { GitHubStepPanel } from "@/components/console/onboarding/flow/steps/github";
import { ScorerPicker } from "@/components/console/onboarding/flow/steps/scorer-picker";
import { SlackStepPanel } from "@/components/console/onboarding/flow/steps/slack";
import { resolveConfig } from "@/config";
import type { DashboardChoice } from "@/lib/console/onboarding/flow/dashboard-choices";
import type { FormContext } from "@/lib/views/evals/eval-form";
import { alertStarters } from "./alert-starters";
import { firstEvalSetup } from "./first-eval";
import { onboardingFlowEnabled } from "./gate";
import { flowForMember } from "./member";
import { readNamingFlow } from "./readers";
import { scorerStarters } from "./scorer-starters";
import {
  deriveFlow,
  firstRun,
  ONBOARDING_STEPS,
  type OnboardingFacts,
  type OnboardingStepId,
  type StepState,
} from "./steps";

/**
 * The console side of the flow: the panel of each step, the stepper beside it, the Overview
 * checklist, and the switch in front of both. The model they draw is `walk.test.ts`'s.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";

const ROUTER = { push() {}, replace() {}, refresh() {}, prefetch() {}, back() {}, forward() {} };

/** Rendered under an app router, for the parts that skip and move on. */
function html(element: ReactElement): string {
  return renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: ROUTER as never }, element),
  );
}

function flowOf(facts: OnboardingFacts, skipped: OnboardingStepId[] = []) {
  return deriveFlow(facts, new Set(skipped));
}

function panelProps(id: OnboardingStepId, state: StepState): StepPanelProps {
  return {
    project: { id: PROJECT, name: "support-copilot", slug: "support-copilot" },
    organization: { id: "org-1", slug: "acme", plan: "free" } as StepPanelProps["organization"],
    step: { id, state },
    nextHref: "/onboarding/next",
    consoleHref: `/console/${id}`,
    ratelUrl: "https://ratel.example",
    ingestUrl: "https://ratel.example/v1/traces",
  };
}

test("every step of the flow has a panel, and no panel is for a step the flow lacks", () => {
  assert.deepEqual(Object.keys(STEP_PANELS).sort(), [...ONBOARDING_STEPS].sort());
});

// Traces, backfill, the sample, GitHub, Slack and the alert read (a key, the edition's imports,
// the sample project, the repositories, the Slack connection, the project's numbers): the page
// renders them on the server.
const READING_PANELS: readonly OnboardingStepId[] = [
  "traces",
  "backfill",
  "sample",
  "github",
  "slack",
  "alert",
  "scorer",
  "dashboards",
  "evals",
];
const SYNC_PANELS = ONBOARDING_STEPS.filter((id) => !READING_PANELS.includes(id));

test("each panel names its step", () => {
  for (const id of SYNC_PANELS) {
    const out = html(createElement(STEP_PANELS[id] as never, panelProps(id, "todo")));
    assert.match(out, /<h1/, `${id}: the page's title`);
  }
});

test("the evals step runs a first eval in the card, once a sandbox and a scorer exist", () => {
  const picker = (ctx: FormContext) =>
    html(
      createElement(EvalPicker, {
        projectId: PROJECT,
        nextHref: "/next",
        ctx,
        setup: firstEvalSetup(ctx),
        sandboxHref: "/onboarding/p?step=sandbox",
        scorerHref: "/onboarding/p?step=scorer",
      }),
    );
  const noSandbox = picker({ sandboxes: [], library: [] });
  assert.match(noSandbox, /href="\/onboarding\/p\?step=sandbox"/);
  assert.doesNotMatch(noSandbox, />Run eval</);
  const ready = picker({
    sandboxes: [{ name: "support-bot", versions: [{ id: "v1", label: "v1", params: [] }] }],
    library: [
      {
        source: "predefined",
        id: "no_error",
        name: "Runs without errors",
        description: null,
        kind: "code" as never,
        usable: true,
        why: null,
        settings: [],
        evalName: null,
      },
    ],
  });
  assert.match(ready, /support-bot/);
  assert.match(ready, /value="20"/);
  assert.doesNotMatch(ready, /href=/);
});

test("the scorer step asks for the person's words first, the starters the traces carry under them", () => {
  const scorer = (content: boolean) =>
    html(
      createElement(ScorerPicker, {
        projectId: PROJECT,
        nextHref: "/onboarding/next",
        starters: scorerStarters({ content, p95Ms: 4_300 }),
      }),
    );
  const withContent = scorer(true);
  const field = withContent.indexOf("What does a good run do?");
  assert.ok(field >= 0, "the field is there");
  assert.ok(field < withContent.indexOf("Answers the request"), "the field comes first");
  assert.match(withContent, /Or start from a suggestion/);
  assert.match(withContent, /Answers in under 9 seconds/);
  assert.doesNotMatch(withContent, /href=/);
  assert.doesNotMatch(scorer(false), /Answers the request/, "no content, no judge of it");
});

test("the dashboards step asks for words first, two or three templates under them, a quiet note", () => {
  const picker = (choices: DashboardChoice[], describe = true) =>
    html(
      createElement(DashboardPicker, { projectId: PROJECT, nextHref: "/next", choices, describe }),
    );
  const some = picker([
    { id: "cost", name: "Cost", description: "Spend by model.", missing: [] },
    { id: "quality", name: "Quality", description: "Traces.", missing: ["No traces yet"] },
  ]);
  const field = some.indexOf(">Describe the dashboard<");
  assert.ok(field >= 0 && field < some.indexOf("Cost"), "the field comes first");
  assert.match(some, />Generate</);
  assert.match(some, /Or start from a template/);
  assert.match(some, /No traces yet\. It fills in once the data arrives\./);
  assert.doesNotMatch(some, /text-warning/, "a missing table is a quiet note, not a warning");
  assert.doesNotMatch(some, /href=/);
  const noModel = picker([], false);
  assert.doesNotMatch(noModel, /Describe the dashboard|Generate/);
  assert.match(noModel, /aria-label="Dashboard name"/);
});

test("the alert step asks for words first, the ready-made alerts on a base under them, no query", () => {
  const baseline = { errorRate: 0.042, dailyCost: null, p95Ms: null };
  const out = html(
    createElement(AlertPicker, {
      projectId: PROJECT,
      nextHref: "/onboarding/next",
      starters: alertStarters(baseline),
      target: { kind: "channel", channelId: "C1", label: "#support" },
      describe: true,
    }),
  );
  const field = out.indexOf(">Describe the alert<");
  assert.ok(field >= 0 && field < out.indexOf("Error rate goes up"), "the field comes first");
  assert.match(out, /Draft alert/);
  assert.match(out, /Above 9% over 1 hour\. Now 4\.2%\./);
  assert.doesNotMatch(out, /Daily cost goes up/, "no cost numbers, no cost proposal");
  assert.match(out, /Ratel posts in #support\./);
  assert.doesNotMatch(out, /RQL|select |from traces/i, "no query anywhere in the step");
  assert.doesNotMatch(out, /href=/);
});

test("with no model and no base, the alert step is its review alone, at above 5% over 1 hour, no query", () => {
  const baseline = { errorRate: null, dailyCost: null, p95Ms: null };
  const out = html(
    createElement(AlertPicker, {
      projectId: PROJECT,
      nextHref: "/onboarding/next",
      starters: alertStarters(baseline),
      target: null,
      describe: false,
    }),
  );
  assert.doesNotMatch(out, /Describe the alert|goes up\. Now|Now /);
  assert.match(out, /Threshold \(%\)/);
  assert.match(out, /value="5"/);
  assert.match(out, /Error rate/);
  assert.match(out, /1 hour/);
  assert.doesNotMatch(out, /RQL|select |from traces/i, "no query anywhere in the step");
  assert.doesNotMatch(out, /href=/);
});

test("GitHub and Slack have their own panels, done in place (panels.test.ts decides what they show)", () => {
  assert.equal(STEP_PANELS.github, GitHubStepPanel);
  assert.equal(STEP_PANELS.slack, SlackStepPanel);
});

test("a done step says so instead of its how-to and links nowhere; a skipped one shows as one to do, a running one has no note", async () => {
  const done = html(
    (await (STEP_PANELS.scorer as (props: StepPanelProps) => Promise<ReactElement>)(
      panelProps("scorer", "done"),
    )) as ReactElement,
  );
  assert.match(done, /Scorer added\./);
  assert.doesNotMatch(done, /href=/, "a done step links nowhere: the flow goes on under the card");
  // A step has its title and no subtitle: the agent's line over it is its one sentence.
  assert.doesNotMatch(done, /<header[^>]*>(?:(?!<\/header>).)*<p /, "no line under the title");
  const running = html(
    createElement(STEP_PANELS.sandbox as never, panelProps("sandbox", "running")),
  );
  assert.doesNotMatch(running, /Running in the background/);
  // Skipped is for now: the step shows as one to do, and doing it makes it done.
  const skipped = html(
    createElement(STEP_PANELS.sandbox as never, panelProps("sandbox", "skipped")),
  );
  const todo = html(createElement(STEP_PANELS.sandbox as never, panelProps("sandbox", "todo")));
  assert.doesNotMatch(skipped, /Skipped/);
  assert.equal(skipped, todo);
});

test("the name step shows the project's name and service name, read-only", () => {
  const out = html(createElement(STEP_PANELS.name as never, panelProps("name", "done")));
  assert.match(out, /support-copilot/);
  assert.doesNotMatch(out, /<input|<form|<button/);
});

test("before the project exists, the flow counts every step but the hidden ones, the name first", async () => {
  const flow = await readNamingFlow(
    { organizationId: "org-1" },
    {
      switchOn: async () => true,
      sampleCard: async () => null,
      githubReady: async () => true,
      slackReady: async () => true,
    },
  );
  const ids = flow.steps.map((step) => step.id);
  assert.equal(ids[0], "name");
  assert.equal(ids[1], "traces", "the person's own runs come right after the name");
  assert.equal(ids.at(-1), "evals");
  assert.ok(!ids.includes("backfill"), "no backfill port: hidden");
  assert.ok(!ids.includes("sample"), "no sample card: hidden");
  assert.equal(ids.length, 9);
  assert.equal(firstRun(flow).steps.length, 3, "the naming page's 1 / 3: name, runs, dashboard");
});

test("the checklist lists the steps left and continues at the next one", () => {
  const flow = flowOf({ name: "done", traces: "done", github: "running", scorer: "todo" });
  const out = html(
    createElement(OnboardingChecklist, { projectId: PROJECT, flow, canDismiss: true }),
  );
  assert.match(out, /Next steps/);
  // Offers, not unfinished setup: no count of steps, no "finish", no "continue setup".
  assert.doesNotMatch(out, /steps done|Finish setting up|Continue setup|To do/);
  const listed = [...out.matchAll(/\?step=([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(listed)], ["scorer", "github"], "the next first, then the list");
  assert.doesNotMatch(out, /step=name|step=traces/, "done steps are not listed");
  assert.match(out, />Dismiss</);
});

test("the checklist shows the next three steps left and counts the rest", () => {
  const flow = flowOf({
    name: "done",
    traces: "done",
    slack: "todo",
    github: "todo",
    scorer: "todo",
    alert: "todo",
    dashboards: "todo",
  });
  const out = html(
    createElement(OnboardingChecklist, { projectId: PROJECT, flow, canDismiss: true }),
  );
  const listed = [...out.matchAll(/<li[^>]*>.*?\?step=([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(listed, ["dashboards", "alert", "scorer"]);
  assert.match(out, />2 more</);
});

test("the checklist is not drawn once complete, nor when only background work is left", () => {
  const complete = flowOf({ name: "done", traces: "done", scorer: "todo" }, ["scorer"]);
  assert.equal(
    html(
      createElement(OnboardingChecklist, { projectId: PROJECT, flow: complete, canDismiss: true }),
    ),
    "",
  );
  const waiting = flowOf({ name: "done", github: "running", traces: "done" });
  assert.equal(
    html(
      createElement(OnboardingChecklist, { projectId: PROJECT, flow: waiting, canDismiss: true }),
    ),
    "",
  );
});

test("inside a support session the checklist offers no dismissal", () => {
  const flow = flowOf({ name: "done", traces: "done", alert: "todo" });
  const out = html(
    createElement(OnboardingChecklist, { projectId: PROJECT, flow, canDismiss: false }),
  );
  assert.match(out, /Next steps/);
  assert.doesNotMatch(out, /Dismiss/);
});

function actions(state: StepState, nextHref: string | null, skippable = true): string {
  return html(
    createElement(StepActions, {
      projectId: PROJECT,
      step: "slack",
      state,
      skippable,
      nextHref,
      dashboardHref: `/project/${PROJECT}`,
    }),
  );
}

test("a step to do can be skipped for now, and nothing else competes with the step", () => {
  const out = actions("todo", "/onboarding/p?step=traces");
  assert.match(out, />Skip for now</);
  assert.doesNotMatch(out, /href=/, "the arrows and the close button move on, not the footer");
});

test("a skipped step shows as one to do; nothing undoes a skip", () => {
  const out = actions("skipped", "/next");
  assert.match(out, />Skip for now</);
  assert.doesNotMatch(out, /Undo skip|type="checkbox"|>Continue</);
});

test("a done or running step goes on", () => {
  for (const state of ["done", "running"] as const) {
    const out = actions(state, "/next");
    assert.doesNotMatch(out, /Skip for now|Undo skip|type="checkbox"/);
    assert.match(out, /href="\/next"[^>]*>Continue</);
  }
});

test("the step's own action goes in the row under the step, after Skip for now", () => {
  const out = actions("todo", "/next");
  assert.match(out, />Skip for now<\/button><\/span><span id="onboarding-step-cta"/);
  const picker = html(
    createElement(ScorerPicker, {
      projectId: PROJECT,
      nextHref: "/next",
      starters: scorerStarters({ content: false, p95Ms: 4_300 }),
    }),
  );
  assert.doesNotMatch(picker, />Add scorer</, "drawn in the row once the page runs");
});

test("the last step finishes at the dashboard, and the name step offers no skip", () => {
  assert.match(actions("done", null), new RegExp(`href="/project/${PROJECT}"[^>]*>Finish<`));
  assert.doesNotMatch(actions("todo", "/next", false), /Skip/);
});

const project = { id: PROJECT, organizationId: "org-1" };
const aFlow = flowOf({ name: "done", traces: "todo" });

/** The real switch, decided by this config in the open-source edition. */
function switchFrom(flags: { onboardingFlow?: boolean }) {
  const config = resolveConfig({ override: { flags } });
  return (subject: Parameters<typeof onboardingFlowEnabled>[0]) =>
    onboardingFlowEnabled(subject, { config, edition: "Ratel OSS", port: undefined });
}

test("with onboardingFlow off the flow is not read: the page is not found and no checklist shows", async () => {
  let reads = 0;
  const flow = await flowForMember(project, "user-1", {
    enabled: switchFrom({}),
    readFlow: async () => {
      reads += 1;
      return aFlow;
    },
  });
  assert.equal(flow, null);
  assert.equal(reads, 0);
});

test("with onboardingFlow on the member gets the project's flow", async () => {
  const flow = await flowForMember(project, "user-1", {
    enabled: switchFrom({ onboardingFlow: true }),
    readFlow: async () => aFlow,
  });
  assert.equal(flow, aFlow);
});

test("the switch is asked for the organization, the project and the member", async () => {
  const subjects: unknown[] = [];
  await flowForMember(project, "user-1", {
    enabled: async (subject) => {
      subjects.push(subject);
      return false;
    },
    readFlow: async () => aFlow,
  });
  assert.deepEqual(subjects, [{ organizationId: "org-1", projectId: PROJECT, actor: "user-1" }]);
});
