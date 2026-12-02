import assert from "node:assert/strict";
import { test } from "node:test";
import { SLACK_AGENT_BOT_SCOPES, slackAgentAppSetup } from "./app";

const ORIGIN = "https://ratel.example.com";

test("the agents' app setup names each Slack setting that a press or a DM needs, in Slack's order", () => {
  const setup = slackAgentAppSetup(ORIGIN);
  assert.deepEqual(
    setup.map(({ where }) => where),
    [
      "Socket Mode",
      "Interactivity & Shortcuts",
      "Event Subscriptions",
      "App Home",
      "OAuth & Permissions",
      "Basic Information",
      "Install App",
    ],
  );
  const text = setup
    .map(({ where, what, urls }) => `${where}: ${what} ${urls.join(" ")}`)
    .join("\n");
  assert.match(text, /Socket Mode: Off\./);
  assert.ok(text.includes(`${ORIGIN}/api/integrations/slack/interactions`));
  assert.ok(text.includes(`${ORIGIN}/api/integrations/slack/events`));
  assert.match(text, /message\.im/);
  assert.match(text, /Messages Tab/);
  assert.ok(text.includes(`${ORIGIN}/api/integrations/slack/callback`));
  assert.ok(text.includes(`${ORIGIN}/api/integrations/slack/link/callback`));
  for (const scope of SLACK_AGENT_BOT_SCOPES) assert.ok(text.includes(scope), scope);
  assert.match(text, /openid/);
  assert.match(text, /Signing Secret/);
  assert.match(text, /[Rr]einstall/);
});

test("each setting carries the URLs to copy, and only the settings that have one", () => {
  const withUrls = slackAgentAppSetup(ORIGIN).filter(({ urls }) => urls.length > 0);
  assert.deepEqual(
    withUrls.map(({ where, urls }) => [where, urls]),
    [
      ["Interactivity & Shortcuts", [`${ORIGIN}/api/integrations/slack/interactions`]],
      ["Event Subscriptions", [`${ORIGIN}/api/integrations/slack/events`]],
      [
        "OAuth & Permissions",
        [
          `${ORIGIN}/api/integrations/slack/callback`,
          `${ORIGIN}/api/integrations/slack/link/callback`,
        ],
      ],
    ],
  );
});
