import assert from "node:assert/strict";
import { test } from "node:test";
import { repositoriesToLink, slackOffer } from "./panels";

const REPO = { repositoryId: 7, fullName: "acme/support-bot" };
const INSTALLED = {
  isAdmin: true,
  appReady: true,
  installations: 1,
  linked: [],
  available: [REPO],
};

test("github: an admin picks a repository once the App is installed", () => {
  assert.deepEqual(repositoriesToLink(INSTALLED), [REPO]);
  // An installation that reaches no repository still asks to pick (and to add some on GitHub).
  assert.deepEqual(repositoriesToLink({ ...INSTALLED, available: [] }), []);
});

test("github: before that, and for a member who is no admin, there is none to pick", () => {
  for (const over of [
    { installations: 0 },
    { appReady: false },
    { isAdmin: false },
    { linked: [REPO] },
  ]) {
    assert.equal(repositoriesToLink({ ...INSTALLED, ...over }), null);
  }
});

const SLACK = { isAdmin: true, connected: false, canStore: true, configured: true };

test("slack: an admin connects it, then picks the channel", () => {
  assert.equal(slackOffer(SLACK), "connect");
  assert.equal(slackOffer({ ...SLACK, connected: true }), "pick");
  // A live connection wins over a deployment that lost its key store since.
  assert.equal(slackOffer({ ...SLACK, connected: true, canStore: false }), "pick");
});

test("slack: nothing is offered without an app or a key store, nor to a member who is no admin", () => {
  assert.equal(slackOffer({ ...SLACK, configured: false }), null);
  assert.equal(slackOffer({ ...SLACK, canStore: false }), null);
  assert.equal(slackOffer({ ...SLACK, isAdmin: false }), null);
  assert.equal(slackOffer({ ...SLACK, isAdmin: false, connected: true }), null);
});
