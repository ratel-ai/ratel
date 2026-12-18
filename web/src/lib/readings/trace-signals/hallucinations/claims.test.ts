import assert from "node:assert/strict";
import { test } from "node:test";
import {
  claimedActionClasses,
  claimWithoutCall,
} from "@/lib/readings/trace-signals/hallucinations/claims";

/**
 * A claim no call made: the reply says an action of a kind was done, and no
 * call of that kind worked in the turn. The rule task completion's
 * `claimed_without_action` and the hallucination kind `claimed_without_call`
 * share.
 */

const classes = (reply: string) => [...claimedActionClasses(reply)].sort();

test("a claim's verb gives its action class, in English", () => {
  assert.deepEqual(classes("I've sent the email to Ada."), ["create"]);
  assert.deepEqual(classes("Archived the project."), ["remove"]);
  assert.deepEqual(classes("The ticket has been updated."), ["change"]);
  assert.deepEqual(classes("I created the task and closed the old one."), ["change", "create"]);
});

test("a claim's verb gives its action class, in Turkish", () => {
  assert.deepEqual(classes("E-postayı gönderdim."), ["create"]);
  assert.deepEqual(classes("Görevi güncelledim."), ["change"]);
  assert.deepEqual(classes("Projeyi sildim."), ["remove"]);
  assert.deepEqual(classes("Toplantı notu eklendi."), ["create"]);
});

test("a claim with no known verb has no class, and is never read", () => {
  assert.deepEqual(classes("Done."), []);
  assert.deepEqual(classes("Completed."), []);
  assert.deepEqual(classes("Tamamlandı."), []);
  assert.deepEqual(classes("I've saved it for you."), []);
  assert.equal(claimWithoutCall("Done.", []), null);
  assert.equal(claimWithoutCall("Bitti.", []), null);
});

test("a claimed action with no OK call of its class is read; with one, it is not", () => {
  assert.equal(claimWithoutCall("I've sent the email to Ada.", ["search_contacts"]), "create");
  assert.equal(claimWithoutCall("I've sent the email to Ada.", []), "create");
  assert.equal(claimWithoutCall("I've sent the email to Ada.", ["send_email"]), null);
  assert.equal(claimWithoutCall("Archived the project.", ["get_project"]), "remove");
  assert.equal(claimWithoutCall("Archived the project.", ["archive_project"]), null);
  assert.equal(claimWithoutCall("E-postayı gönderdim.", ["list_contacts"]), "create");
  assert.equal(claimWithoutCall("E-postayı gönderdim.", ["mail__send_message"]), null);
  assert.equal(claimWithoutCall("Projeyi sildim.", ["projects.list"]), "remove");
  // Two claims: the one no call made is read.
  assert.equal(
    claimWithoutCall("I created the task and closed the old one.", ["create_task"]),
    "change",
  );
});

test("a turn where a call of no known class worked is not read: it may be the action", () => {
  assert.equal(claimWithoutCall("I've sent the email to Ada.", ["gmail_message"]), null);
  assert.equal(claimWithoutCall("E-postayı gönderdim.", ["outlook"]), null);
});

test("a reply that admits the failure, asks, or sets a condition claims nothing", () => {
  assert.equal(claimWithoutCall("I couldn't send the email: the server refused it.", []), null);
  assert.equal(claimWithoutCall("Sorry, the project was not archived.", []), null);
  assert.equal(claimWithoutCall("E-postayı gönderemedim, maalesef bir hata oldu.", []), null);
  assert.equal(claimWithoutCall("Should I have sent the email?", []), null);
  assert.equal(claimWithoutCall("Once I have updated it, I'll tell you.", []), null);
  assert.equal(claimWithoutCall(null, []), null);
  assert.equal(claimWithoutCall("", []), null);
});
