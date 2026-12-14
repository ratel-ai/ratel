/**
 * What the guided tour says, and what it points at.
 *
 * Kept out of the component so the copy can be read, reviewed, and tested
 * without a DOM. This is the first thing a new account ever reads about the
 * product, and it is the part most likely to go stale as surfaces move.
 *
 * The tour walks the rail, one item per step, in rail order: what each place
 * is for, so the reader knows where to look before they need it. It names the
 * few places a new reader needs, not every page.
 *
 * Each step names a `data-tour` attribute rather than a CSS class or a
 * structural selector. A class is a styling decision somebody will change
 * without knowing the tour depends on it; an explicit attribute is a contract
 * that shows up in a grep. The rail derives each anchor from its item's id
 * (`nav-<id>`, see `components/shell/Sidebar.tsx`), so a renamed item drops
 * its step rather than spotlighting the wrong thing. Steps whose target is not
 * on the page are dropped at runtime (see `resolveTourSteps`), so a rail
 * without Quality, or a project that is not the demo, gets a shorter tour
 * instead of a spotlight on nothing.
 *
 * Agent health's anchor, `data-tour="agent-health"`, is rendered by the rail
 * only while the `cloud-agent-health` flag is on, so the flag gates the step
 * with no second check here; until the rail renders it, the step is simply
 * dropped. Agent health is a top-level project entry in Monitor, so
 * its row is on screen wherever the tour runs (a folded entry would be
 * skipped, see `isSpotlightable`).
 *
 * The tour ends on the project agent: the demo's cards that wait in Needs you (`needs-you`, only
 * while cards show), the floating agent (`project-agent`, on every project page while it is not
 * hidden) and a question about the demo's own data that the last step puts in the agent's box.
 * The tour never sends it: the member does, so the tour itself never calls a model. A deployment
 * with no model for the agent gets `bodyWithoutModel`, which says what to set (`tourStepsFor`).
 */

/** Where the card prefers to sit. Flipped at runtime when it would overflow. */
export type TourPlacement = "right" | "bottom" | "left" | "top";

export interface TourStep {
  /** What analytics records as `step_id`, so it stays as first shipped. */
  id: string;
  /** Value of the `data-tour` attribute on the element to spotlight. */
  target: string;
  title: string;
  body: string;
  placement: TourPlacement;
  /** Present only when the step describes the demo project's own data. */
  demoOnly?: boolean;
  /** The body when this deployment has no model for the agent (`agentModelConfig`). */
  bodyWithoutModel?: string;
  /**
   * The body for a reader who may look but not change (the open-source demo visitor, ADR-0027),
   * when `body` asks for a change. It wins over `bodyWithoutModel`.
   */
  bodyReadOnly?: string;
  /** A button that ends the tour and opens the project agent with `prompt` in its box, not sent. */
  agentPrompt?: { label: string; prompt: string };
}

/** The floating agent's anchor (`FloatingAgent.tsx`). */
export const AGENT_TOUR_TARGET = "project-agent";
/** The demo's question for the agent. The demo seed answers it in a chat (`agents/demo/site-copilot.ts`). */
export const DEMO_AGENT_QUESTION = "Why does track_material_delivery fail so often?";
/** The tour covers the page, so the agent opens after it. */
const OPEN_AGENT = "After the tour, click it or press ⌘E (Ctrl+E on Windows and Linux).";
/** What a read-only reader does to make a change. */
const READ_ONLY = "This demo is read-only: sign in as the admin to change it.";
const NO_MODEL =
  "This install has no model for the agent yet: set ANTHROPIC_API_KEY (or ANTHROPIC_BACKEND=bedrock) in .env and restart.";

export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: "v2-overview",
    target: "nav-overview",
    title: "Overview: how this project is doing",
    body: "The numbers, your agents and MCP servers, the Health score and what needs attention. Edit to add, remove, move and resize the widgets.",
    bodyReadOnly: `The numbers, your agents and MCP servers, the Health score and what needs attention. ${READ_ONLY}`,
    placement: "right",
  },
  {
    id: "agent-health",
    target: "agent-health",
    title: "Agent health: what your agent gets wrong",
    body: "It reads your agent's own traces and names what trips it up: detours, tools that crowd out the right one, and what in your catalog to change.",
    placement: "right",
  },
  {
    id: "v2-traces",
    target: "nav-traces",
    title: "Traces: what happened in a run",
    body: "Every run reads like a conversation: the ask, each step, the tools it called and what it cost.",
    placement: "right",
  },
  {
    id: "v2-catalog",
    target: "nav-catalog",
    title: "Context: what your agent can use",
    body: "Review prompts, tools, skills and models. Open Tools & Skills to see Adaptive Ranking.",
    placement: "right",
  },
  {
    id: "demo-notice",
    target: "demo-notice",
    title: "This project is not yours",
    body: "We seeded it so the tour had something to point at. Nothing in it is real, nothing you do to it matters, and you can delete it the moment it stops being useful.",
    placement: "bottom",
    demoOnly: true,
  },
  {
    id: "command-palette",
    target: "command-palette",
    title: "⌘K reaches every page",
    body: "Search by name or by what you are trying to do: try “spans”, “credits”, or “API key”.",
    placement: "right",
  },
  {
    id: "agent-needs-you",
    target: "needs-you",
    title: "The agent leaves cards for you",
    body: "Here the agent left cards from the demo's traces. Accept a proposal to apply it, with no model call, or use Copy prompt to hand a card to Claude Code.",
    bodyReadOnly: `Here the agent left cards from the demo's traces. Use Copy prompt to hand a card to Claude Code. ${READ_ONLY}`,
    placement: "bottom",
    demoOnly: true,
  },
  {
    id: "agent-widget",
    target: AGENT_TOUR_TARGET,
    title: "Ask the project agent",
    body: `It reads this project's traces, health and context. ${OPEN_AGENT} Enter works with you on this page. ⌘Enter asks in the background, and the answer comes back as a card.`,
    bodyWithoutModel: `It reads this project's traces, health and context. ${OPEN_AGENT} ${NO_MODEL} Until then it answers with what to set, and its cards still work.`,
    bodyReadOnly: `It reads this project's traces, health and context. ${OPEN_AGENT} Its Agent page has a chat it already answered. To ask it yourself, sign in as the admin.`,
    placement: "top",
  },
  {
    id: "agent-try",
    target: AGENT_TOUR_TARGET,
    title: "Try a question about the demo",
    body: `Ask the agent puts “${DEMO_AGENT_QUESTION}” in its box. Send it: the agent reads the failed traces and answers from them.`,
    bodyWithoutModel: `Ask the agent puts “${DEMO_AGENT_QUESTION}” in its box. ${NO_MODEL} Without a model, a sent question gets only a note on what to set.`,
    bodyReadOnly: `Ask the agent puts “${DEMO_AGENT_QUESTION}” in its box. This demo is read-only, so it does not send: the answered chat on the Agent page shows what it says. To send it, sign in as the admin.`,
    placement: "top",
    demoOnly: true,
    agentPrompt: { label: "Ask the agent", prompt: DEMO_AGENT_QUESTION },
  },
];

/**
 * The steps for this project and deployment, before the page is read: the demo's steps only on
 * the demo project, the read-only text for a reader who may not change anything, else the agent's
 * no-model text when the agent has no model.
 */
export function tourStepsFor(
  steps: readonly TourStep[],
  {
    isDemoProject,
    agentHasModel,
    readOnly = false,
  }: { isDemoProject: boolean; agentHasModel: boolean; readOnly?: boolean },
): TourStep[] {
  return steps
    .filter((step) => !step.demoOnly || isDemoProject)
    .map((step) => {
      if (readOnly && step.bodyReadOnly) return { ...step, body: step.bodyReadOnly };
      if (!agentHasModel && step.bodyWithoutModel) return { ...step, body: step.bodyWithoutModel };
      return step;
    });
}

/**
 * The steps that can actually run: those whose target is on the page, in
 * definition order. A tour that spotlights a missing element renders a hole in
 * the middle of the screen and explains something the reader cannot see, which
 * is worse than not offering that step at all.
 */
export function resolveTourSteps(
  steps: readonly TourStep[],
  hasTarget: (target: string) => boolean,
): TourStep[] {
  return steps.filter((step) => hasTarget(step.target));
}

/**
 * Whether an element can carry a spotlight: it has a box, and it is not folded
 * away (a folded rail group keeps its links in the DOM with a real height,
 * clipped to nothing, under `inert`).
 */
export function isSpotlightable(
  box: { width: number; height: number },
  insideHiddenSubtree: boolean,
): boolean {
  return !insideHiddenSubtree && box.width > 0 && box.height > 0;
}
