import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { foldInto } from "./fold";

/** The browser holds the welcome while the next page comes: how long, on a page of the test. */

const FROM = "/onboarding";
let parts = new Set<string>();
let changed = () => {};
let isHeld = false;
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
    querySelector: (selector: string) =>
      [...parts].some((part) => selector.includes(part)) ? {} : null,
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

test("the welcome folds as soon as the first card is there", async () => {
  foldInto(go);
  await settle();
  assert.equal(isHeld, true);
  arrive();
  await show("data-setup-card");
  assert.equal(isHeld, false);
});

test("a next page with no setup card ends the hold too, once it has read what it shows", async () => {
  foldInto(go);
  await show("data-skeleton");
  assert.equal(isHeld, true, "the welcome is still the page");
  arrive();
  await show("data-skeleton");
  assert.equal(isHeld, true, "the page reads its first card");
  await show();
  assert.equal(isHeld, false);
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
