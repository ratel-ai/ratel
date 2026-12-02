# Proof: the Project Agent reacts to a push

Local run, 2026-12-01: open-source edition (`next dev` on port 39480, `FF_AGENTS=1`, `FF_GITHUB_REPOSITORIES=1`, `RATEL_CRON=external`), a new Postgres 16 container, the configured Anthropic model. The demo `web/scripts/demo-github-flow.mts` ran with `DEMO_DATABASE_URL` (the console's database) and `DEMO_MCP_URL` (the console's MCP endpoint).

| File | What it shows |
|---|---|
| `01-console-card.gif` | The Overview with the agent's card in the stack, then the floating agent (Cmd+E) on the Traces page with the same card |
| `02-overview-card.png` | The card on the Overview |
| `03-floating-agent-card.png` | The card in the floating agent |
| `04-terminal-demo.gif` | The demo run: step 11 (push, outbox, routine run, one card, `get_agent_card` over MCP HTTP) and step 12 (a push with nothing notable, no card) |
| `terminal-demo.log` | The text output of the same run |

The data is synthetic: the repository is the demo's fake GitHub App, and the traces are seeded by the demo.
