import assert from "node:assert/strict";
import { test } from "node:test";
import { TooltipProvider } from "@ratel/design-system/tooltip";
import {
  AppRouterContext,
  type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement } from "react";
import { prerenderToNodeStream } from "react-dom/static";
import { SidebarContent, tourAnchor } from "@/components/console/shell/Sidebar";
import { consoleNav, flattenNav } from "@/lib/console/navigation";
import {
  AGENT_TOUR_TARGET,
  DEMO_AGENT_QUESTION,
  isSpotlightable,
  resolveTourSteps,
  TOUR_STEPS,
  tourStepsFor,
} from "@/lib/console/onboarding/tour-steps";
import type { ShellSession } from "@/lib/console/shell-view";

/**
 * Owned (ADR-0004): upstream's cases, with the project rail read from `consoleNav` (stage spine
 * off and on), and one more that renders the sidebar and looks for each step's anchor.
 */

test("every declared step names a distinct id and a target", () => {
  const ids = new Set(TOUR_STEPS.map((step) => step.id));
  assert.equal(ids.size, TOUR_STEPS.length, "step ids must be unique");
  for (const step of TOUR_STEPS) {
    assert.ok(step.target.length > 0, `${step.id} needs a target`);
    assert.ok(step.title.length > 0, `${step.id} needs a title`);
    assert.ok(step.body.length > 0, `${step.id} needs a body`);
  }
});

// A step whose element is absent would spotlight a hole in the middle of the
// screen and explain something the reader cannot see.
test("steps whose target is missing are dropped, in order", () => {
  const present = new Set(["nav-overview", "nav-catalog", "command-palette"]);

  const resolved = resolveTourSteps(TOUR_STEPS, (target) => present.has(target));

  assert.deepEqual(
    resolved.map((step) => step.id),
    ["v2-overview", "v2-catalog", "command-palette"],
  );
});

// One step per rail item, in rail order, then the search every page shares.
test("the tour walks the rail in its own order", () => {
  const rail = new Set([
    "nav-overview",
    "agent-health",
    "nav-traces",
    "nav-catalog",

    "command-palette",
  ]);

  assert.deepEqual(
    resolveTourSteps(TOUR_STEPS, (target) => rail.has(target)).map((step) => step.id),
    ["v2-overview", "agent-health", "v2-traces", "v2-catalog", "command-palette"],
  );
});

// The rail anchors each item as `nav-<id>`, so a renamed item would silently
// drop its step: every navigation step must name an item the rail can render.
test("every navigation step names an item of the project rail", () => {
  const navSteps = TOUR_STEPS.filter((step) => step.target.startsWith("nav-"));
  assert.deepEqual(
    navSteps.map((step) => step.target),
    ["nav-overview", "nav-traces", "nav-catalog"],
  );
  {
    const rail = consoleNav({ projectId: "project", additions: [] });
    const anchors = new Set(flattenNav(rail).map((item) => `nav-${item.id}`));
    for (const step of navSteps)
      assert.ok(
        anchors.has(step.target),
        `${step.id} points at ${step.target}, which the rail does not render`,
      );
  }
});

// The anchors are attributes the sidebar writes: a step is only as good as the markup it finds.
test("the sidebar renders an anchor for every step that is not about the demo project", async () => {
  const router = {
    back() {},
    forward() {},
    prefetch() {},
    push() {},
    replace() {},
    refresh() {},
  } as unknown as AppRouterInstance;
  const project = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Agent",
    organizationId: "o1",
    slug: "agent",
    isDemo: false,
  };
  // The rail as it streams in: its reads already in, rendered to the end of every Suspense.
  const sidebar = async (collapsed: boolean) => {
    const { prelude } = await prerenderToNodeStream(
      createElement(
        AppRouterContext.Provider,
        { value: router },
        createElement(
          PathnameContext.Provider,
          { value: `/project/${project.id}` },
          createElement(
            SearchParamsContext.Provider,
            { value: new URLSearchParams() },
            createElement(
              TooltipProvider,
              null,
              createElement(SidebarContent, {
                data: {
                  session: Promise.resolve<ShellSession>({
                    organizationName: "Acme",
                    organizationSlug: "acme",
                    organizations: [{ id: "o1", name: "Acme", slug: "acme", role: "admin" }],
                    projects: [project],
                    account: null,
                    theme: "dark",
                  }),
                  switches: Promise.resolve({ hiddenOrganizationNav: {} }),
                },
                statics: {
                  editionNav: [],
                  organizationNav: [],
                  projectNav: [],
                  scopeSwitcher: null,
                  accountMenuItems: null,
                },
                collapsed,
                onSearch() {},
                onShortcuts() {},
              }),
            ),
          ),
        ),
      ),
    );
    let html = "";
    for await (const chunk of prelude) html += chunk;
    return html;
  };
  // The agent's steps point at the floating agent, which the shell renders beside the rail.
  const steps = TOUR_STEPS.filter((step) => !step.demoOnly && step.target !== AGENT_TOUR_TARGET);
  const html = await sidebar(false);
  for (const step of steps)
    assert.match(
      html,
      new RegExp(`data-tour="${step.target}"`),
      `${step.id}: no ${step.target} anchor in the rail`,
    );
  // Collapsed, the rail is icons only: the top-level items and the search keep their anchors.
  const collapsed = await sidebar(true);
  for (const target of ["nav-overview", "agent-health", "nav-traces", "nav-catalog"])
    assert.match(collapsed, new RegExp(`data-tour="${target}"`));
  assert.match(collapsed, /data-tour="command-palette"/);
  assert.equal(tourAnchor({ id: "health" } as Parameters<typeof tourAnchor>[0]), "agent-health");
});

test("a page with no tour targets resolves to no steps", () => {
  assert.deepEqual(
    resolveTourSteps(TOUR_STEPS, () => false),
    [],
  );
});

test("the steps about the demo's own data are the ones gated on the demo project", () => {
  const demoOnly = TOUR_STEPS.filter((step) => step.demoOnly);
  assert.deepEqual(
    demoOnly.map((step) => step.id),
    ["demo-notice", "agent-needs-you", "agent-try"],
  );
});

test("the tour ends on the project agent: what it is, then a question about the demo to ask it", () => {
  const ids = tourStepsFor(TOUR_STEPS, { isDemoProject: true, agentHasModel: true }).map(
    (step) => step.id,
  );
  assert.deepEqual(ids.slice(-3), ["agent-needs-you", "agent-widget", "agent-try"]);
  const real = tourStepsFor(TOUR_STEPS, { isDemoProject: false, agentHasModel: true });
  assert.deepEqual(
    real.filter((step) => step.target === AGENT_TOUR_TARGET).map((step) => step.id),
    ["agent-widget"],
  );
  assert.ok(real.every((step) => !step.demoOnly));
});

test("only the last step offers the demo question, to put in the agent's box and not send", () => {
  const steps = tourStepsFor(TOUR_STEPS, { isDemoProject: true, agentHasModel: false });
  const offering = steps.filter((step) => step.agentPrompt);
  assert.deepEqual(
    offering.map((step) => step.id),
    ["agent-try"],
  );
  assert.equal(offering[0]?.agentPrompt?.prompt, DEMO_AGENT_QUESTION);
  assert.equal(steps.at(-1)?.id, "agent-try");
});

test("without a model the agent's steps say what to set, and with one they do not", () => {
  const without = tourStepsFor(TOUR_STEPS, { isDemoProject: true, agentHasModel: false });
  const withModel = tourStepsFor(TOUR_STEPS, { isDemoProject: true, agentHasModel: true });
  for (const id of ["agent-widget", "agent-try"]) {
    const off = without.find((step) => step.id === id);
    const on = withModel.find((step) => step.id === id);
    assert.match(off?.body ?? "", /ANTHROPIC_API_KEY/, id);
    assert.doesNotMatch(on?.body ?? "", /ANTHROPIC_API_KEY/, id);
  }
  // The other steps read the same either way.
  const same = (step: { id: string }) =>
    !step.id.startsWith("agent-") || step.id === "agent-health";
  assert.deepEqual(without.filter(same), withModel.filter(same));
});

// The rail renders the anchor only while `cloud-agent-health` is on, so a
// project without the flag gets the tour without it, unchanged otherwise.
test("the Agent health step runs only when its anchor is on the page", () => {
  const withoutFlag = new Set(["nav-overview", "nav-traces", "nav-catalog"]);
  const withFlag = new Set([...withoutFlag, "agent-health"]);

  assert.deepEqual(
    resolveTourSteps(TOUR_STEPS, (target) => withoutFlag.has(target)).map((step) => step.id),
    ["v2-overview", "v2-traces", "v2-catalog"],
  );
  assert.deepEqual(
    resolveTourSteps(TOUR_STEPS, (target) => withFlag.has(target)).map((step) => step.id),
    ["v2-overview", "agent-health", "v2-traces", "v2-catalog"],
  );
});

test("the Agent health step targets its own anchor and is not demo-only", () => {
  const step = TOUR_STEPS.find((candidate) => candidate.id === "agent-health");
  assert.ok(step);
  assert.equal(step.target, "agent-health");
  assert.ok(!step.demoOnly);
});

// A folded submenu keeps its links in the DOM with a real height, clipped to
// nothing: spotlighting one draws a hole around an invisible row.
test("a target needs a box and must not sit in a folded subtree", () => {
  assert.equal(isSpotlightable({ width: 200, height: 32 }, false), true);
  assert.equal(isSpotlightable({ width: 200, height: 32 }, true), false);
  assert.equal(isSpotlightable({ width: 0, height: 0 }, false), false);
  assert.equal(isSpotlightable({ width: 200, height: 0 }, false), false);
});

// The open-source demo visitor is read-only (ADR-0027): no step asks it to send, accept or edit.
test("for a read-only reader, no step asks to send, accept or edit, and each says how to do it", () => {
  for (const agentHasModel of [true, false]) {
    const steps = tourStepsFor(TOUR_STEPS, { isDemoProject: true, agentHasModel, readOnly: true });
    for (const step of steps) {
      assert.doesNotMatch(step.body, /Send it|Accept a proposal|Edit to add/, step.id);
    }
    for (const id of ["v2-overview", "agent-needs-you", "agent-widget", "agent-try"]) {
      assert.match(steps.find((step) => step.id === id)?.body ?? "", /sign in as the admin/i, id);
    }
    assert.equal(
      steps.at(-1)?.agentPrompt?.prompt,
      DEMO_AGENT_QUESTION,
      "the question still shows",
    );
  }
  const writable = tourStepsFor(TOUR_STEPS, { isDemoProject: true, agentHasModel: true });
  assert.doesNotMatch(writable.map((step) => step.body).join(" "), /sign in as the admin/i);
});
