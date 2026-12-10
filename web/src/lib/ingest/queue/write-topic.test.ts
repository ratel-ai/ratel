import assert from "node:assert/strict";
import { test } from "node:test";
import { createComposition } from "@/lib/composition";
import { writeTopicFor } from "./write-topic";

const ORG = "00000000-0000-4000-8000-000000000001";

test("the open-source edition has no topic hook: every organization goes to the configured topic", async () => {
  const { ingestTopicFor } = createComposition("oss");
  assert.equal(ingestTopicFor, undefined);
  assert.equal(await writeTopicFor(ORG, "ratel-ingest", ingestTopicFor), "ratel-ingest");
});

test("an edition's answer comes first, and no answer falls back to the configured topic", async () => {
  const asked: string[] = [];
  const hook = async (organizationId: string) => {
    asked.push(organizationId);
    return organizationId === ORG ? "ingest-moving" : undefined;
  };
  assert.equal(await writeTopicFor(ORG, "ratel-ingest", hook), "ingest-moving");
  assert.equal(await writeTopicFor("other", "ratel-ingest", hook), "ratel-ingest");
  assert.deepEqual(asked, [ORG, "other"]);
});

test("a failing hook fails the write: the request is refused, never sent elsewhere", async () => {
  await assert.rejects(
    writeTopicFor(ORG, "ratel-ingest", async () => {
      throw new Error("down");
    }),
    /down/,
  );
});
