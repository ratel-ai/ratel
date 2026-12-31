import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { foldInto } from "./fold";

/** The browser holds the page of the project step while the next page comes: how long, on a page of the test. */

const FROM = "/onboarding";
let parts = new Set<string>();
/** What Next keeps in the document of the pages from before: nobody sees it. */
let hidden = new Set<string>();
let changed = () => {};
let isHeld = false;
/** Whether a part of the page answers the selector: the skeleton, or the card of a step. */
const isIn = (selector: string, part: string) =>
  part.endsWith("skeleton")
    ? selector.includes(part)
    : selector.includes("data-setup-card") &&
      !selector.includes(`:not([data-setup-card="${part}"])`);
const place = { pathname: FROM };
const kept: Record<string, PropertyDescriptor | undefined> = {};
const fakes: Record<string, unknown> = {
  location: place,
  window: {
    matchMedia: () => ({ matches: false }),
    setTimeout: (run: () => void, after: number) => setTimeout(run, after),
    clearTimeout: (timer: NodeJS.Timeout) => clearTimeout(timer),
  },
  document: {
    documentElement: { dataset: {} },
    body: {},
    querySelectorAll: (selector: string) =>
      [parts, hidden].flatMap((page) =>
        [...page]
          .filter((part) => isIn(selector, part))
          .map(() => ({ checkVisibility: () => page === parts })),
      ),
    startViewTransition: (update: () => Promise<void>) => {
      isHeld = true;
      const finished = update().then(() => {
        isHeld = false;
      });
      return { ready: Promise.resolve(), finished };
    },
  },
  MutationObserver: class {
    constructor(run: () => void) {
      changed = run;
    }
    observe() {}
    disconnect() {
      changed = () => {};
    }
  },
};

before(() => {
  for (const [name, value] of Object.entries(fakes)) {
    kept[name] = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
});
after(() => {
  for (const [name, was] of Object.entries(kept)) {
    if (was) Object.defineProperty(globalThis, name, was);
    else Reflect.deleteProperty(globalThis, name);
  }
});
beforeEach(() => {
  parts = new Set();
  hidden = new Set();
  place.pathname = FROM;
});

const settle = async () => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};
/** The page has these parts now. */
const show = async (...now: string[]) => {
  parts = new Set(now);
  changed();
  await settle();
};
const go = () => {};
const arrive = () => {
  place.pathname = "/project/p1";
};

test("the card turns as soon as the first card of the Overview is there", async () => {
  // The page that the person leaves has a card in front too.
  parts = new Set(["name"]);
  foldInto(go);
  await settle();
  assert.equal(isHeld, true);
  arrive();
  await show("traces");
  assert.equal(isHeld, false);
});

test("a next page with no setup card ends the hold too, once it has read what it shows", async () => {
  foldInto(go);
  await show("data-skeleton");
  assert.equal(isHeld, true, "the project step is still the page");
  arrive();
  await show("data-shell-skeleton");
  assert.equal(isHeld, true, "the menu is not there yet");
  await show("data-skeleton");
  assert.equal(isHeld, true, "the page reads its first card");
  await show();
  assert.equal(isHeld, false);
});

test("the hidden page of another project does not end the hold, and does not make it longer", async () => {
  hidden = new Set(["traces", "data-skeleton"]);
  foldInto(go);
  await settle();
  assert.equal(isHeld, true, "its card is in front, but nobody sees it");
  arrive();
  await show("data-shell-skeleton");
  assert.equal(isHeld, true);
  await show("traces");
  assert.equal(isHeld, false);
  foldInto(go);
  await show();
  assert.equal(isHeld, false, "its skeleton is no part of this page");
});

test("the hold is never longer than one second", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  foldInto(go);
  await settle();
  t.mock.timers.tick(999);
  await settle();
  assert.equal(isHeld, true);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(isHeld, false);
});
