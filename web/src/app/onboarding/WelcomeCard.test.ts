import assert from "node:assert/strict";
import nodeModule, { createRequire } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { ComponentProps } from "react";
import type { CreateProjectState } from "./actions";

/*
 * The real card in a DOM, with a creation that takes its time. React holds a navigation until the
 * creation ends, so only a run of the two together shows where a person who leaves arrives.
 */

type Dom = new (html: string, options: object) => { window: Window & typeof globalThis };
// The DOM of the tests of the design system: this package has none of its own.
const { JSDOM } = createRequire(
  new URL("../../../../packages/design-system/package.json", import.meta.url),
)("jsdom") as { JSDOM: Dom };
// React looks for a DOM when it loads, so it comes before its import.
const { window } = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
// What the card of the deck measures and draws: jsdom has no layout and no canvas.
class NoSizes {
  observe() {}
  disconnect() {}
}
window.HTMLCanvasElement.prototype.getContext = () => null;
window.matchMedia = () => ({ matches: false }) as MediaQueryList;
/** Ends the creation that runs now. */
let answer: (state: CreateProjectState) => void = () => {};
Object.assign(globalThis, {
  window,
  document: window.document,
  HTMLElement: window.HTMLElement,
  FormData: window.FormData,
  ResizeObserver: NoSizes,
  IS_REACT_ACT_ENVIRONMENT: true,
  createProjectForTest: () =>
    new Promise<CreateProjectState>((resolve) => {
      answer = resolve;
    }),
});
// The server actions are calls to a server here, as they are in a browser.
const SILENT = [
  "skipOnboardingStepsAction",
  "trackOnboardingActionAction",
  "trackOnboardingStepAction",
];
const ACTIONS = `data:text/javascript,${[
  "export const createProjectAction = () => globalThis.createProjectForTest();",
  ...SILENT.map((name) => `export const ${name} = async () => {};`),
].join("")}`;
type Resolve = (specifier: string, context: object) => { url: string; shortCircuit?: boolean };
type Load = (
  url: string,
  context: object,
) => { format: string; source?: unknown; shortCircuit?: boolean };
type Hooks = {
  resolve(...args: [...Parameters<Resolve>, Resolve]): ReturnType<Resolve>;
  load(...args: [...Parameters<Load>, Load]): ReturnType<Load>;
};
// `@types/node` does not have it yet.
const { registerHooks } = nodeModule as unknown as { registerHooks(hooks: Hooks): void };
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "@/app/onboarding/actions"
      ? { url: ACTIONS, shortCircuit: true }
      : next(specifier, context),
  // The card loads with its styles.
  load: (url, context, next) =>
    url.endsWith(".css")
      ? { format: "module", source: "", shortCircuit: true }
      : next(url, context),
});

const { act, Activity, createElement, startTransition, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { freshKeys } = await import("@/lib/console/onboarding/fresh-key");
const { FreshVisit } = await import("./FreshVisit");
const { WelcomeCard } = await import("./WelcomeCard");
/** The parts of the card that load as chunks of their own. */
const chunks = () =>
  Promise.all([
    import("./SetupPage"),
    import("@/components/console/onboarding/setup/SetupDeckCard"),
  ]);

const made = (id: string): CreateProjectState => ({
  ok: true,
  id,
  name: "support",
  slug: "support",
  apiKey: `key-of-${id}`,
  keyRevealable: false,
});

const CARD = {
  card: {
    step: "name",
    cardId: "setup:name",
    words: { topic: ["Setup"], title: "Create your project", text: "", pose: "waving" },
    covers: [],
    place: 1,
    total: 5,
    mood: "night",
  },
  progress: { index: 1, total: 5, states: [] },
} as unknown as ComponentProps<typeof WelcomeCard>;

/** `/onboarding` in the router: a navigation is a transition, and a page that is left stays, hidden. */
function Router({ nav }: { nav: { show(page: string): void } }) {
  const [page, setPage] = useState("/onboarding");
  nav.show = (next) => startTransition(() => setPage(next));
  return createElement(Activity, {
    mode: page === "/onboarding" ? "visible" : "hidden",
    children: createElement(FreshVisit, null, createElement(WelcomeCard, CARD)),
  });
}

async function openPage(t: { after(end: () => Promise<void>): void }) {
  const opened: string[] = [];
  const nav = { show: (_page: string) => {} };
  const container = window.document.getElementById("root") as HTMLElement;
  const root = createRoot(container);
  const router = { replace: (href: string) => opened.push(href), prefetch() {} };
  await act(() =>
    root.render(
      createElement(
        AppRouterContext.Provider,
        { value: router as never },
        createElement(Router, { nav }),
      ),
    ),
  );
  t.after(async () => act(() => root.unmount()));
  await act(async () => {
    await chunks();
    await setImmediate();
  });
  const field = () => container.querySelector('input[name="name"]') as HTMLInputElement | null;
  return {
    opened,
    field,
    go: (page: string) => act(() => nav.show(page)),
    create: () =>
      act(() => {
        const event = new window.Event("submit", { bubbles: true, cancelable: true });
        field()?.form?.dispatchEvent(event);
      }),
    type: (name: string) =>
      act(() => {
        const input = field() as HTMLInputElement;
        const { set } = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "value",
        ) as PropertyDescriptor;
        set?.call(input, name);
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
      }),
    end: (state: CreateProjectState) => act(async () => answer(state)),
  };
}

test("the project opens one time for a person who stays on the page", async (t) => {
  const page = await openPage(t);
  await page.type("support");
  await page.create();
  assert.deepEqual(page.opened, []);
  await page.end(made("p1"));
  assert.deepEqual(page.opened, ["/project/p1"]);
});

test("a person who leaves during the creation is not taken to the project", async (t) => {
  const page = await openPage(t);
  await page.type("support");
  await page.create();
  await page.go("/org/acme");
  await page.end(made("p2"));
  assert.deepEqual(page.opened, []);
  assert.equal(page.field(), null, "the page that the person asked for is there");
  assert.equal(freshKeys.read("p2")?.apiKey, "key-of-p2", "the traces card can still show the key");

  await page.go("/onboarding");
  assert.equal(page.field()?.value, "", "the next visit starts with an empty form");
  assert.deepEqual(page.opened, []);
});
