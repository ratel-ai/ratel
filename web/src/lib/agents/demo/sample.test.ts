import assert from "node:assert/strict";
import { test } from "node:test";
import { sampleSeams } from "@/lib/console/onboarding/sample-seams";
import {
  cardStateOf,
  readSample,
  SAMPLE_PREPARING_MS,
  type SampleReadDeps,
  sampleCardId,
} from "./sample";

test("a card that still waits for a decision is open; a decided or ended one is decided", () => {
  assert.equal(cardStateOf(null), null);
  for (const status of ["open", "applying", "failed"]) assert.equal(cardStateOf(status), "open");
  for (const status of ["resolved", "acknowledged", "superseded", "expired"]) {
    assert.equal(cardStateOf(status), "decided");
  }
});

const NOW = 1_700_000_000_000;

function deps(over: Partial<SampleReadDeps> = {}): SampleReadDeps {
  return {
    sampleProjectId: async () => "p-demo",
    cardStatus: async () => "open",
    seedClaimedAt: async () => new Date(NOW - 86_400_000),
    now: () => NOW,
    ...over,
  };
}

test("no sample project and no seed at work: nothing to read", async () => {
  const read = await readSample(
    "o-1",
    deps({
      sampleProjectId: async () => null,
      cardStatus: async () => assert.fail("no card is read without a project"),
      seedClaimedAt: async () => null,
    }),
  );
  assert.equal(read, null);
});

test("the sample's card is the alert proposal of its project", async () => {
  const asked: string[] = [];
  const read = await readSample(
    "o-1",
    deps({
      cardStatus: async (projectId, cardId) => {
        asked.push(`${projectId}:${cardId}`);
        return "resolved";
      },
    }),
  );
  assert.deepEqual(read, {
    projectId: "p-demo",
    cardId: sampleCardId("p-demo"),
    card: "decided",
    preparing: false,
  });
  assert.deepEqual(asked, [`p-demo:${sampleCardId("p-demo")}`]);
});

test("a sample seeded before the cards has a project and no card", async () => {
  const read = await readSample("o-1", deps({ cardStatus: async () => null }));
  assert.deepEqual(read, { projectId: "p-demo", cardId: null, card: null, preparing: false });
});

test("a seed claimed a moment ago is being prepared: its card reads as open", async () => {
  const justNow = async () => new Date(NOW - 5_000);
  const noProjectYet = await readSample(
    "o-1",
    deps({ sampleProjectId: async () => null, seedClaimedAt: justNow }),
  );
  assert.deepEqual(noProjectYet, { projectId: null, cardId: null, card: "open", preparing: true });
  const noCardYet = await readSample(
    "o-1",
    deps({ cardStatus: async () => null, seedClaimedAt: justNow }),
  );
  assert.deepEqual(noCardYet, { projectId: "p-demo", cardId: null, card: "open", preparing: true });
});

test("a seed that never finished stops being prepared after a while", async () => {
  const read = await readSample(
    "o-1",
    deps({
      sampleProjectId: async () => null,
      seedClaimedAt: async () => new Date(NOW - SAMPLE_PREPARING_MS),
    }),
  );
  assert.equal(read, null);
});

test("loading the module fills the onboarding's seams", () => {
  assert.equal(typeof sampleSeams.cardState, "function");
  assert.equal(typeof sampleSeams.seedAgent, "function");
});
