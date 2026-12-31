# Slack

An organization's Slack app and its one connected workspace, for the alerts (`../alerts`). Core-owned.

Self-hosting: [`docs/self-hosting/integrations.md`](../../../../../docs/self-hosting/integrations.md)
is the setup guide. In short: an alert's incoming webhook needs only `RATEL_SECRET_KEY` and works
on `localhost`; the Slack app needs an https `APP_PUBLIC_URL`; a direct message to a person is never
sent on open source, because the open-source session has no member email (`memberEmail` is null).

| Table | Holds |
|---|---|
| `slack_apps` | the app an organization saved: its client id, its client secret and its signing secret, sealed (migrations 0053, 0103) |
| `slack_connections` | the connected workspace: its team, the bot token sealed, when Slack refused it, and the scopes Slack granted (`scopes`, migration 0092; null for an older connection) |
| `slack_user_links` | a Slack user of a workspace and the Ratel user (`externalId`) who proved to be them, per organization (migration 0103) |

All are keyed on the organization id, with no foreign key: the core has no organizations table.

| File | Holds |
|---|---|
| `types.ts`, `errors.ts` | what a page may know, and Slack's codes as a person reads them; safe for the browser |
| `app.ts` | the app to install and its signing secret (the edition's `slackApp` port, else the saved one), the required scopes (`SLACK_BOT_SCOPES`), the optional DM scopes (`SLACK_DM_SCOPES`), the optional file scopes (`SLACK_FILE_SCOPES`: `files:write`, `channels:join`), the manifest link, the consent link and the Sign in with Slack link. The bot scopes include `im:history` for the DMs to the bot; the manifest also has the user scope `openid`, interactivity, the `message.im` event subscription and the messages tab; `slackAgentAppSetup`, the same settings for an app that exists already (below) |
| `app-actions.ts` | `changeSlackApp`: save and remove, for organization admins |
| `install.ts`, `state.ts` | Add to Slack and the callback; the state is sealed, for one person, for 10 minutes. `returnTo=onboarding` on the start route brings the person back to the project's Overview, where the setup card that started it is (`installLanding`), else to the project's Notifications page |
| `signature.ts` | `verifySlackRequest`: the signature and the timestamp of a request from Slack, against the signing secret of each organization that connected its workspace; the team comes from a form, an interaction's payload or an Events API JSON body |
| `link.ts` | the connect flow (`/api/integrations/slack/link/start` and `/callback`) and `slackActor`: the Ratel user who pressed, or the prompt to connect |
| `forget.ts` | `forgetOrganization`: ends the token and deletes both rows, when an edition deletes the organization (`CoreServices.forgetOrganization`) |
| `connection-actions.ts` | the channel list, and disconnect (admins) |
| `channels.ts` | the channel list, the access check, the post to a channel (text, or text and blocks, with its `ts`), the reply in the thread of a message (`replyInThread`), a file shared in a channel (`uploadToChannel`), the update in place, a modal, the DM target of an email (`directMessageTarget`) and the post to a person (`postToUser`), and the end of a token, with the bot token |
| `api.ts` | one Web API call with a deadline and no redirect, on `node:https`; `slackUploader`: the bytes of a file to Slack's upload URL, the same way, without the token |
| `store.ts`, `workspace.ts` | the rows; only `readSlackApp` and `botTokenOf` open a secret |

Rules:

- The client secret, the signing secret, the token, the code and the state are never logged, never
  in an event, an error or an answer. An error keeps Slack's code only, when it reads as one.
- A request from Slack is trusted only when its signature matches and its timestamp is within five
  minutes. The team id read before the check only picks which secrets to try.
- A Slack user is linked only after the person, signed in to Ratel as a member of the organization,
  signs in with Slack (OpenID Connect): the Slack user comes from Slack's answer, never from the link.
  The user token that comes with it is ended at once. An unlinked Slack user gets a prompt and nothing runs.
- Only an organization admin connects or disconnects Slack, in the console and through MCP.
- An exchanged token that is not kept is ended in Slack (`auth.revoke`): a refused install, a failed
  save, or the second of two callbacks.
- A live connection is never replaced: disconnect first. A lost one may be.
- A token that Slack refuses, or that cannot be opened, is a lost connection.
- `chat:write.public` reaches the workspace's public channels. Any other channel needs an invite.
- The consent and the manifest ask for `SLACK_BOT_SCOPES`, `SLACK_DM_SCOPES` (`users:read`,
  `users:read.email`) and `SLACK_FILE_SCOPES` (`files:write`, `channels:join`). An install needs only
  `SLACK_BOT_SCOPES`; the scopes Slack granted are kept.
- A file (the chart of an alert) needs the app in the channel, where `chat:write.public` posts a
  text without it: `conversations.info`, and `conversations.join` for a public channel it is not in
  (`channels:join`; else, and for a private one, `not_in_channel` and no upload). Then
  `files.getUploadURLExternal` (name, length, alt text), the bytes to the upload URL (https only,
  no token), and `files.completeUploadExternal` with `channel_id`. Without `files:write` in the
  granted scopes (an older connection keeps none) it is `missing_scope` and Slack is not called. A
  live connection is never replaced: to get the new scopes, disconnect, then Add to Slack (the
  alert channels stay).
- A direct message: `users.lookupByEmail` finds the person by email (`users:read.email`), then
  `chat.postMessage` posts to their user id (`chat:write` only, no `im:write`). Without the DM
  scopes (an older connection keeps none) it is `no_scope`: connect again. An email that no member
  has is `not_found`. The email goes to Slack only: never in a log, an event, an error or an answer.
- The origin of the redirect URL is `APP_PUBLIC_URL`, else `BASE_URL`. Slack accepts https only.
- `SLACK_URL` is Slack's own address, another one for GovSlack.

## Slack app setup for agents

The agents' buttons and DMs need these settings in the Slack app. The manifest of
`slackManifestUrl` sets them; for an app that exists already, Settings › Slack lists them from
`slackAgentAppSetup` (`app.ts`), with the URLs to copy. `<origin>` is `APP_PUBLIC_URL`, else `BASE_URL`.

1. Socket Mode: off. With it on, Slack sends presses and DMs over a socket that Ratel never opens,
   and no request reaches Ratel: nothing shows in its logs.
2. Interactivity & Shortcuts: on, Request URL `<origin>/api/integrations/slack/interactions`.
3. Event Subscriptions: on, Request URL `<origin>/api/integrations/slack/events`, bot event `message.im`.
4. App Home: Messages Tab on, and people may send messages from it.
5. OAuth & Permissions: redirect URLs `<origin>/api/integrations/slack/callback` and
   `<origin>/api/integrations/slack/link/callback`; the bot scopes of `SLACK_BOT_SCOPES`, the
   optional bot scopes of `SLACK_DM_SCOPES` and `SLACK_FILE_SCOPES`, and the user scope `openid`.
6. Basic Information: the Signing Secret, saved in Ratel (an edition supplies its own, such as Cloud's
   `SLACK_SIGNING_SECRET`).
7. After a change of scopes or events: reinstall with Add to Slack from Ratel, not from Slack's own
   page. An install from Slack's page never calls Ratel's callback, so Ratel stores no connection.
