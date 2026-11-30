# `lib/agents` — the Project Agent and the User Agent

The agents that answer in the Agent tab, on MCP and on Slack, and that run routines and make
cards. [ADR-0014](../../../../docs/adr/0014-agents-on-the-operations.md) records the architecture:
the tools are the MCP operations, a proposal is an operation call, the Project Agent acts as a
project service identity, a run is a job, and limits live in the platform edition.

Everything here is behind the `agents` flag (`FF_AGENTS`). The folder is at layer L7, beside
`lib/mcp` (ADR-0004).

| File | Holds |
|---|---|
| `config.ts` | `agentModelConfig`: the provider (Anthropic API or Bedrock), the key, the cheap model and the strong model. It follows the Claude client's rule: `ANTHROPIC_BACKEND=bedrock` never reads the key. `AGENTS_CHEAP_MODEL` and `AGENTS_STRONG_MODEL` override the default models. |
| `tools/toolset.ts` | `buildAgentToolset`: the MCP operations that the flags and the identity allow, in a Ratel SDK `ToolCatalog`, offered as the AI SDK tools `search_capabilities` and `invoke_tool`. Each call goes through `dispatchOperation`. An `act` call without a consent token returns `needs_proposal` and does not dispatch. Secret params are absent from the model's schemas and dropped from calls; `redactArgs` gives the form of args that may be stored. |
| `tools/risk.ts` | `riskClass` (`read` or `act`, from `mutates`; `propose` arrives with the cards) and `ConsentToken` (an accepted proposal or a person's explicit command). |
| `schema.ts` | `agent_threads` (status `idle`, `running`, `failed` or `stopped`; the run's job, heartbeat and trace id), `agent_messages` (author `human`, `agent` or `system`; parts: text, compact tool calls, acknowledgements; `handled_at` once a run took it) and `agent_usage` (one row per model call: organization, user or none, agent, thread, model, tokens, cost). |
| `threads/store.ts` | `ThreadStore` over Postgres. `postMessage` and `finishRun` lock the thread row, so a message is taken by the run in progress or starts one `agent_run` job: never a second run, never an unanswered message. A thread whose job ended while it says `running` reads as failed, and a new message restarts it. `test-support.ts` is the same store in memory. |
| `threads/types.ts` | threads, messages, message parts and usage records as the code sees them. |
| `runtime/run.ts` | `runAgentTurn`, one `agent_run` job: it takes the thread's new messages and answers step by step. Between steps it takes the messages that arrived, acknowledges each at once, and steers (the message joins the work now) or queues it (answered after the current answer). Each model call writes one usage record; the per-run budget (`AGENTS_RUN_BUDGET_USD`), the step cap (`AGENTS_RUN_MAX_STEPS`) and `beforeModelCall` stop it with a message. A throw leaves the thread failed. |
| `runtime/model.ts` | the model seam: one step over the Vercel AI SDK (`generateText`, one step, the Anthropic or the Bedrock EU provider) and the cheap model's steer-or-queue decision. |
| `runtime/job.ts` | the job wired to the database, the model config, the project agent identity (`projectAgentAuth`), `trackModelCall` and the run's trace id. |
| `runtime/prompt.ts` | the Project Agent's system prompt: tool results are data; an `act` tool needs a proposal. |
| `register.ts` | the `agent_run` handler in the project's log context, as one `invoke_agent agent_run` span; `liveJobs` spares a run with a heartbeat in the last 3 minutes. |
| `usage/gate.ts` | `agentBudgetGate`: the run's question to the entitlements port (`checkAgentBudget`) before each model call; a refusal becomes the thread's message, naming the cap (organization or user) and its reset. The open-source edition always allows. |
| `usage/store.ts`, `usage/actions.ts` | `agentUsageByAgent` (calls, tokens and cost per agent in a window) and `readAgentUsage`: the limit state for every member, the usage for organization admins. The Agent tab's Usage section and `get_agent_usage` read it. |
| `gate.ts` | `agentsEnabled` and `agentsOrganizationIds`: the `agents` flag for a subject, and the organizations whose rail shows the Agent tab. |
| `threads/actions.ts` | what a member does with the agent, on the console and on MCP: `sendAgentMessage`, `listAgentThreads` (open and closed), `readAgentThread`, behind `authorizeAgent` (session, project membership, flag; a support session may only read). |
| `threads/dto.ts` | threads and messages as the browser gets them. |
| `sections.ts` | the Agent tab's sections, in one list (Chat now; routines, memory and settings later). |
| `paths.ts` | `agentHref`: the Agent tab, optionally on one thread. |

The console page is `app/(console)/project/[projectId]/agent/` (its server actions in `actions.ts`) and its UI `components/console/agent/`. The MCP operations are `send_agent_message`, `list_agent_threads`, `get_agent_thread` and `get_agent_usage` (`lib/mcp/operations/project-agent.ts`), listed only with the flag on for the caller.
