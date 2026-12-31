import assert from "node:assert/strict";
import { test } from "node:test";
import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { cardLook } from "./card-look-gate";

const config = (cardDeck?: boolean) => ({
  flags: { cardDeck } as never,
  experimentalFeatures: false,
});

test("the cards are plain until the switch is on", async () => {
  const look = (on?: boolean) =>
    cardLook({}, { config: config(on), edition: "oss", port: undefined });
  assert.equal(await look(), "plain");
  assert.equal(await look(false), "plain");
  assert.equal(await look(true), "deck");
});

test("an edition decides the look for the organization, the project and the person", async () => {
  const asked: FlagSubject[] = [];
  const port = {
    enabled: async (_: string, subject: FlagSubject) => {
      asked.push(subject);
      if (subject.actor === "lost") throw new Error("no answer");
      return subject.organizationId === "o1";
    },
  };
  const look = (subject: FlagSubject) =>
    cardLook(subject, { config: config(), edition: "other", port });
  const subject = { organizationId: "o1", projectId: "p1", actor: "u1" };
  assert.equal(await look(subject), "deck");
  assert.deepEqual(asked, [subject]);
  assert.equal(await look({ organizationId: "o2", actor: "u1" }), "plain");
  assert.equal(await look({ ...subject, actor: "lost" }), "plain", "a failed read is plain");
});
