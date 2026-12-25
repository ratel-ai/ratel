import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  ContentCall,
  TurnContent,
} from "@/lib/readings/trace-signals/hallucinations/content-rules";
import { correctsFact } from "@/lib/readings/trace-signals/hallucinations/corrections";

/** Every name, id and amount here is invented. */

const call = (name: string, args: unknown): ContentCall => ({ name, args, result: "{}" });
const turn = (ask: string, calls: ContentCall[], reply: string): TurnContent => ({
  ask,
  asks: [ask],
  calls,
  reply,
});
const estimate = (year: number, job = "the lobby") => call("estimate", { job, year });
const before = turn("What does it cost?", [estimate(2025)], "It comes to $7,200.");

test("the same tool run again with another value corrects a fact", () => {
  const next = turn(
    "Those are last year's rates.",
    [estimate(2025), estimate(2026)],
    "You're right, it is $8,200.",
  );
  assert.equal(correctsFact(before, next), true);
  // "Instead" names the slip, it does not own up to a failure.
  const swap = turn(
    "I asked about RFI-047.",
    [call("get", { id: "RFI-047" })],
    "My mistake, I read RFI-074 instead of RFI-047.",
  );
  assert.equal(
    correctsFact(turn("RFI-047?", [call("get", { id: "RFI-074" })], "Answered."), swap),
    true,
  );
});

test("a value the person states and the agent takes over corrects a fact, with no call", () => {
  const said = turn("When is it due?", [call("get", {})], "It is due on Friday.");
  const next = (ask: string, reply: string) => correctsFact(said, turn(ask, [], reply));
  assert.equal(next("No, it is Thursday.", "You're right, Thursday."), true);
  assert.equal(next("That is not nice of you.", "You're right, sorry about that."), false);
});

test("a matter of taste, another text and a new request correct no fact", () => {
  const image = (message: string, name: string) => call("make_image", { message, name });
  const made = turn(
    "Make an ad",
    [image("An ad with the price in large letters on it", "a")],
    "Here it is.",
  );
  const taste = turn(
    "It is ugly",
    [image("An ad with a photo of the whole team on it", "b")],
    "You're right, I made another.",
  );
  assert.equal(correctsFact(made, taste), false);
  assert.equal(
    correctsFact(made, turn("It is ugly", [], "You're right. Do you have a photo?")),
    false,
  );
  const failed = turn(
    "And the roof?",
    [estimate(2026, "the roof")],
    "I'm sorry, the service didn't respond.",
  );
  assert.equal(correctsFact(before, failed), false);
});

test("an answer with no words states no fact", () => {
  const next = turn("?", [estimate(2026)], "I was wrong earlier.");
  assert.equal(correctsFact({ ...before, reply: "…" }, next), false);
  assert.equal(correctsFact({ ...before, reply: null }, next), false);
});
