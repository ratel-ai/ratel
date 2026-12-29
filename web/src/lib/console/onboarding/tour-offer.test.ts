import assert from "node:assert/strict";
import { test } from "node:test";
import { offersTour, settleTour } from "./tour-offer";

/** One person on a project whose setup is over. */
function person(supportSession = false) {
  let stored: unknown = null;
  const deps = { supportSession, stored: async () => stored };
  return {
    usesACard: () =>
      settleTour(deps, async (status) => {
        stored = status;
      }),
    opens: (setupOver = true, isDemo = false) =>
      offersTour(deps, { isDemo, setupOver: async () => setupOver }),
    leaves: (status: string) => {
      stored = status;
    },
    stored: () => stored,
  };
}

test("the tour opens for a member who joins a project that is set up, not during the setup", async () => {
  const joins = person();
  assert.equal(await joins.opens(), true);
  assert.equal(await joins.opens(false), false);
  assert.equal(await joins.opens(false, true), true, "a sample project has no setup");
});

test("it never opens by itself for who used or skipped a card of the setup", async () => {
  const did = person();
  await did.usesACard();
  assert.equal(await did.opens(), false);
});

test("how a person left the tour before is kept, and a support session records nothing", async () => {
  const finished = person();
  finished.leaves("completed");
  await finished.usesACard();
  assert.equal(finished.stored(), "completed");
  const operator = person(true);
  await operator.usesACard();
  assert.equal(operator.stored(), null);
  assert.equal(await operator.opens(), false);
});
