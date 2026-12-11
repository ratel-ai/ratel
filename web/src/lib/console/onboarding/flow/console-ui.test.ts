import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OnboardingChecklist } from "@/components/console/onboarding/flow/OnboardingChecklist";
import { OnboardingStepper } from "@/components/console/onboarding/flow/OnboardingStepper";
import { StepActions } from "@/components/console/onboarding/flow/StepActions";
import { STEP_PANELS, type StepPanelProps } from "@/components/console/onboarding/flow/steps";
import { AlertPicker } from "@/components/console/onboarding/flow/steps/alert-picker";
import { GitHubStepPanel } from "@/components/console/onboarding/flow/steps/github";
import { SlackStepPanel } from "@/components/console/onboarding/flow/steps/slack";
import { resolveConfig } from "@/config";
import { alertStarters } from "./alert-starters";
import { onboardingFlowEnabled } from "./gate";
import { flowForMember } from "./member";
import { readNamingFlow } from "./readers";
import {
  deriveFlow,
  ONBOARDING_STEPS,
  type OnboardingFacts,
  type OnboardingStepId,
  type StepState,
} from "./steps";
import { stepperItems } from "./walk";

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
    consoleHref: `/console/${id}`,
    ratelUrl: "https://ratel.example",
    ingestUrl: "https://ratel.example/v1/traces",
  };
}

test("every step of the flow has a panel, and no panel is for a step the flow lacks", () => {
  assert.deepEqual(Object.keys(STEP_PANELS).sort(), [...ONBOARDING_STEPS].sort());
});

// Traces, backfill, GitHub, Slack and the alert read (a key, the edition's imports, the
// repositories, the Slack connection, the project's numbers): the page renders them on the server.
const READING_PANELS: readonly OnboardingStepId[] = [
  "traces",
  "backfill",
  "github",
  "slack",
  "alert",
];
const SYNC_PANELS = ONBOARDING_STEPS.filter((id) => !READING_PANELS.includes(id));

/** Steps done in place: their panel to do never sends the person out of the flow. */
const IN_PLACE = new Set(["name", "scorer"]);

test("each panel names its step and, when the step is done on a console page, links to it", () => {
  for (const id of SYNC_PANELS) {
    const out = html(createElement(STEP_PANELS[id] as never, panelProps(id, "todo")));
    assert.match(out, /<h1/, `${id}: the page's title`);
    if (!IN_PLACE.has(id)) {
      assert.match(out, new RegExp(`href="/console/${id}"`), `${id}: the link`);
    }
  }
});

test("the scorer step to do is done in the card: ready-made scorers or one's own, no link out", () => {
  const out = html(createElement(STEP_PANELS.scorer as never, panelProps("scorer", "todo")));
  assert.match(out, /Answers the request/);
  assert.match(out, /Write your own/);
  assert.match(out, />Add scorer</);
  assert.doesNotMatch(out, /href=/);
});

test("the alert step to do is done in the card: ready-made alerts at the project's numbers, no link out", () => {
  const starters = alertStarters({ errorRate: 0.042, dailyCost: null, p95Ms: null });
  const out = html(
    createElement(AlertPicker, {
      projectId: PROJECT,
      nextHref: "/onboarding/next",
      starters,
      target: { kind: "channel", channelId: "C1", label: "#support" },
    }),
  );
  assert.match(out, /Error rate goes up/);
  assert.match(out, /Above 9% over 1 hour\. Now 4\.2%\./);
  assert.match(out, /Daily cost goes up/);
  assert.match(out, /Ratel posts in #support\./);
  assert.match(out, />Add alert</);
  assert.doesNotMatch(out, /href=/);
});

test("GitHub and Slack have their own panels, done in place (panels.test.ts decides what they show)", () => {
  assert.equal(STEP_PANELS.github, GitHubStepPanel);
  assert.equal(STEP_PANELS.slack, SlackStepPanel);
});

test("a done step says so instead of its how-to and links nowhere; a skipped one carries a note, a running one none", () => {
  const done = html(createElement(STEP_PANELS.scorer as never, panelProps("scorer", "done")));
  assert.match(done, /This project has a scorer/);
  assert.doesNotMatch(done, /href=/, "a done step links nowhere: the flow goes on under the card");
  const running = html(
    createElement(STEP_PANELS.sandbox as never, panelProps("sandbox", "running")),
  );
  assert.doesNotMatch(running, /Running in the background/);
  // Skipped, the step keeps its title and drops its how-to: what is left is the way on.
  const skipped = html(
    createElement(STEP_PANELS.dashboards as never, panelProps("dashboards", "skipped")),
  );
  assert.match(skipped, />Skipped\.</);
  assert.doesNotMatch(skipped, /href=/);
});

test("the name step shows the project's name and service name, read-only", () => {
  const out = html(createElement(STEP_PANELS.name as never, panelProps("name", "done")));
  assert.match(out, /support-copilot/);
  assert.doesNotMatch(out, /<input|<form|<button/);
});

test("the stepper links each shown step in the flow's order, the shown one current", () => {
  const flow = flowOf({ name: "done", github: "running", traces: "todo", scorer: "todo" }, [
    "scorer",
  ]);
  const out = html(
    createElement(OnboardingStepper, {
      projectId: PROJECT,
      items: stepperItems(flow, "traces"),
      label: "Setup steps",
    }),
  );
  const hrefs = [...out.matchAll(/href="\/onboarding\/[^?]+\?step=([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs, ["name", "github", "traces", "scorer"], "slack and the rest are hidden");
  assert.match(
    out,
    /aria-current="step" data-state="current"|data-state="current"[^>]*aria-current/,
  );
  assert.match(out, /data-state="running"/);
  assert.match(out, /data-state="skipped"/);
});

test("before the project exists, the flow counts every step but the hidden ones, the name first", async () => {
  const flow = await readNamingFlow({ organizationId: "org-1" }, { switchOn: async () => true });
  const ids = flow.steps.map((step) => step.id);
  assert.equal(ids[0], "name");
  assert.equal(ids.at(-1), "evals");
  assert.ok(!ids.includes("backfill"), "no backfill port: hidden");
  assert.equal(ids.length, 9, "the naming page's 1 / 9");
});

test("the checklist lists the steps left and continues at the next one", () => {
  const flow = flowOf({ name: "done", github: "running", traces: "todo", alert: "done" });
  const out = html(
    createElement(OnboardingChecklist, { projectId: PROJECT, flow, canDismiss: true }),
  );
  assert.match(out, /Finish setting up/);
  assert.match(out, /2 of 4 steps done/);
  assert.match(out, new RegExp(`href="/onboarding/${PROJECT}\\?step=traces"[^>]*>Continue setup`));
  const listed = [...out.matchAll(/\?step=([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(listed)], ["traces", "github"], "the next first, then the list");
  assert.doesNotMatch(out, /step=name|step=alert/, "done steps are not listed");
  assert.match(out, />Dismiss</);
});

test("the checklist shows the next three steps left and counts the rest", () => {
  const flow = flowOf({
    name: "done",
    slack: "todo",
    traces: "todo",
    scorer: "todo",
    alert: "todo",
    dashboards: "todo",
  });
  const out = html(
    createElement(OnboardingChecklist, { projectId: PROJECT, flow, canDismiss: true }),
  );
  const listed = [...out.matchAll(/<li[^>]*>.*?\?step=([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(listed, ["slack", "traces", "scorer"]);
  assert.match(out, /2 more steps after these/);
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
  const flow = flowOf({ name: "done", traces: "todo" });
  const out = html(
    createElement(OnboardingChecklist, { projectId: PROJECT, flow, canDismiss: false }),
  );
  assert.match(out, /Continue setup/);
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

test("a skipped step goes on or undoes the skip; a done or running one goes on", () => {
  const skipped = actions("skipped", "/next");
  assert.match(skipped, />Undo skip</);
  assert.match(skipped, /href="\/next"[^>]*>Continue</);
  for (const state of ["done", "running"] as const) {
    const out = actions(state, "/next");
    assert.doesNotMatch(out, /Skip for now|Undo skip/);
    assert.match(out, /href="\/next"[^>]*>Continue</);
  }
});

function reasoned(state: StepState): string {
  return html(
    createElement(StepActions, {
      projectId: PROJECT,
      step: "backfill",
      state,
      skippable: true,
      skipReason: "I don't have past runs",
      nextHref: "/next",
      dashboardHref: `/project/${PROJECT}`,
    }),
  );
}

test("a step with a reason to skip it asks with a box: ticked, it is skipped and the flow goes on", () => {
  const todo = reasoned("todo");
  assert.match(todo, /type="checkbox"/);
  assert.match(todo, /I don&#x27;t have past runs/);
  assert.doesNotMatch(todo, /checked=""/);
  assert.doesNotMatch(todo, /Skip for now|Continue/);
  const skipped = reasoned("skipped");
  assert.match(skipped, /checked=""/);
  assert.match(skipped, /href="\/next"[^>]*>Continue</);
  assert.doesNotMatch(skipped, /Undo skip/);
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
