# RTL-470: spec section 17 checks, hand run 2026-11-30

Stacks: OSS edition (`next dev`, port 39470, `FF_AGENTS=1`, own `ANTHROPIC_API_KEY`), Cloud edition (ee/src at `beluga/rtl-457-cloud-turns-agents`, dev on 39471 then `next build && next start` on 39472, `DEV_AUTH_BYPASS=1`, `AGENT_FREE_WEEKLY_BUDGET_USD` 0.10 then 0.40). Coding agent: Claude Code (`claude -p`) on the MCP endpoint.

| # | Check | State | Proof |
|---|---|---|---|
| 1 | PA runs the trace sweep on a schedule, makes a real proposal card with a visual | met | `05-needs-you.png` (before the UI review; now `40-overview-stack.png`) (card with 5 failing-trace samples, `change_alert` diff). The sweep ran by its schedule (`0 */6 * * *`; next slot moved to now in the DB), cost $0.394 of $0.50. `11-routine-runs.png` |
| 2 | Member accepts in the Overview widget; action runs as the PA; audit names the member; others see who resolved | met (team view with a second actor, not a second person) | `06-accept.gif`, `06-accepted.png`; audit row: agent `project`, approver `Local operator`, surface `ui`, consent `proposal`. `32-resolved-by-other.png`: a project key accepted over MCP, and the person sees "Accepted by A project API key through MCP on ..." with Ack. A second Clerk person needs real Clerk keys |
| 3 | User asks their UA (MCP or Slack DM) about a project; UA asks the right PA and answers | met (MCP) | `30-mcp-user-agent.md`: UA picked Site Copilot in Second Org, `ask_project_agent` request `e9c3223d...` answered, the UA relayed it. Slack DM: not done, blocked by the same Socket Mode setting (events never reach `/api/integrations/slack/events`) |
| 4 | Self-hosted install runs the agent with its own model key | met | `03-oss-chat.png` (OSS edition, own key, no limit: the gate always allows) |
| 5 | Same card arrives in Slack as one message; buttons work and stay in sync | half met (staging, 2026-12-01) | `01-slack-card.gif`: a card made in the Acme shop support chat on staging arrives in #alerts-test as one message with Accept, Reject, Skip, Defer and Open in Ratel, the second it is made. The buttons are not proven: `02-slack-accept-no-route.png` shows the Accept press failing (Slack's warning mark), and staging got no request on `/api/integrations/slack/interactions`. The Slack app "Ratel - staging" has Socket Mode on, so presses go over a websocket that staging does not open. The owner deferred the app setting. Covered by tests: `web/src/lib/agents/slack/*.test.ts`, `web/src/lib/views/slack/*.test.ts` |
| 6 | Member writes in the card's thread while the agent works; ack at once, steer or queue | met | `07-steer.gif`, `07-steer.png`: ack 1.6 s after the message, decision `steer` |
| 7 | User writes a manual routine in chat; it runs on schedule | met | `08-routine-chat.gif`, `08-routine-created.png`, `11-routine-runs.png` (run "By Schedule" at 10:15 UTC) |
| 8 | Free org hits the org cap; user with only free orgs hits the user cap in all orgs; reset 7 days after first usage | met | `22-org-cap.png`, `23-cloud-usage.png`, `24-cloud-needs-you-limit.png` (org cap, upsell). User cap: earlier spend of $0.20 (org A) and $0.15 (org B) written to `agent_usage`, then real chats stopped in both orgs naming the user cap. `27-user-cap-then-reset.png`: stop, then after moving the window back 7 days a new window opens at the next usage and the agent answers |
| 9 | A coding agent does all of the above through MCP | met except Slack | `09-mcp-run1.md`, `10-mcp-run2.md` (cards list/read/reject+feedback/defer, routines list/run/history, memory read/save, usage, talk to PA), `30-mcp-user-agent.md` (UA), `31-mcp-second-actor.md` (propose + accept) |

## After the agent UI review (merged into the feature at 3252fc7c8)

The agent-ui-review milestone changed how checks 1, 2 and 9 look. The checks themselves still hold.

- Check 1 and 2: the cards are no longer a Needs you widget. The Overview starts with the agent panel: the card stack, then one composer (`40-overview-stack.png`, `41-overview-no-card.png`, `42-overview-scroll.gif`). Accept, Not now, Reply and Dismiss work on the stack (`43-card-stack.gif`, `44-card-proposal.png`). The Free-limit notice and the edition's upsell show above the stack.
- Every project page has a floating agent (Cmd+E): the stack, a question in the background, the answer as a private card (`45-floating-agent.gif`).
- The Agent page is a triage chat: threads left, one chat column, folded tool calls (`46-agent-page.png`, `47-agent-page-tools.png`).
- Check 9 (MCP): `get_overview` has no `needs_you` widget; the cards stay in its data as `needsYou` (`48-mcp-overview.json`).

## Gaps found and fixed (test-first)

- Run budget overrun (scorer_watch $0.3492 of $0.30): the run now reserves each call's worst case (`runtime/run.ts`, `maxOutputTokens` on the model seam).
- Free caps overrun ($0.1216 of $0.10): the gate sends `reserveUsd`; Cloud refuses a call that may pass a cap (ee `billing/agent-budget.ts`).
- Needs you had no Free-limit state (spec 9.1): stop or warning, reset and the edition's upsell, on the console and in `get_overview`.
- A routine made in a PA thread could get `scope: user` from the model and vanish from the team and MCP: now always `project`.
- `get_agent_usage` with a project key showed other projects' usage: a project key or the PA reads its own project only.
- Cloud: the User Agent saw no organizations (no `userMemberships` on the Cloud session port): added.
- Cloud did not compile against the plan's core (`SlackAppPort.signingSecret` missing): added (`SLACK_SIGNING_SECRET`).
- Cloud: `local-dev` MCP token under `DEV_AUTH_BYPASS`, so the OAuth MCP path can be checked locally.
- Scorer watch budget $0.30 -> $0.50: with the reservation, $0.30 stopped it before its findings.

## Not fixed (findings for later)

- Chat answers render Markdown tables as raw text (`07-steer.png`).
- The Overview alerts widget does not refresh after an accepted `change_alert` card (`06-accepted.png`).
- Routine runs show no trace link in OSS (`Trace: none`): self-observability needs the internal project configured.
- The agent wrote a widget's SQL by hand when `draft_widgets` was refused as `act`; `draft_widgets` may be misclassified.
- Cloud `next dev` falls into a reload loop (each GET is followed by a compile); `next start` is fine.
