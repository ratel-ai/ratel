import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessageDto } from "./dto";
import { refusedAsk } from "./refused-ask";
import type { MessagePart } from "./types";

const LIMIT: MessagePart = { type: "limit", cap: "organization", resetsAt: "2027-01-04T00:00:00Z" };

function message(
  id: string,
  author: MessageDto["author"],
  parts: MessagePart[] | string,
  authorId: string | null = author === "human" ? "me" : null,
): MessageDto {
  return {
    id,
    author,
    authorId,
    authorName: null,
    parts: typeof parts === "string" ? [{ type: "text", text: parts }] : parts,
    createdAt: "2026-12-29T00:00:00Z",
    seen: true,
  };
}

const ASK = message("1", "human", "Why did refunds fail?");
const REFUSAL = message("2", "system", [{ type: "text", text: "The agent stopped." }, LIMIT]);

test("a refusal gives the cap, the reset and the words of the ask", () => {
  assert.deepEqual(refusedAsk([ASK, REFUSAL], "me"), {
    messageId: "2",
    cap: "organization",
    resetsAt: "2027-01-04T00:00:00Z",
    ask: "Why did refunds fail?",
  });
});

test("a second refused ask of the thread is its own", () => {
  const again = [ASK, REFUSAL, message("3", "human", "And now?"), { ...REFUSAL, id: "4" }];
  assert.equal(refusedAsk(again, "me")?.messageId, "4");
  assert.equal(refusedAsk(again, "me")?.ask, "And now?");
});

test("no refusal: another stop, a later ask, another person's ask, a routine's run", () => {
  const stopped = message("2", "system", "The run stopped after 20 steps.");
  const cases: MessageDto[][] = [
    [],
    [ASK, stopped],
    [ASK, REFUSAL, message("3", "human", "And now?")],
    [message("1", "human", "Mine", "someone"), REFUSAL],
    [message("1", "routine", "Look at the errors"), REFUSAL],
  ];
  for (const messages of cases) assert.equal(refusedAsk(messages, "me"), null);
  assert.equal(refusedAsk([ASK, REFUSAL], null), null);
});
