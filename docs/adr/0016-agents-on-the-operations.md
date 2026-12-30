# 16. Agents: a Project Agent and a User Agent that run on the MCP operations, as background jobs

## Status

Accepted. The code landed behind the `agents` flag (`FF_AGENTS`), off by default.
RTL-471 removed the flag: the Project Agent and the User Agent are always on.

## Context

Each Ratel project gets a Project Agent (PA): one per project, shared by its team, proactive. Each
user gets a User Agent (UA): personal, across the user's organizations, reachable through MCP and
Slack only. The agents answer questions about the project, run routines, and make cards that a
person accepts, rejects, acks, skips or defers. The surfaces are the Overview "Needs you" widget,
the sidebar Agent tab, Slack and MCP.

The platform already has one tool registry: the MCP operations (`web/src/lib/mcp/operations/`,
about 120, 30 of them change state). Each operation has a scope, zod params, secret params and
`mutates`. The dispatcher (`web/src/lib/mcp/dispatch.ts`) checks the scope, resolves the project,
authorizes the caller and parses the params. Flags hide operations. The job queue
(`web/src/lib/jobs/`, ADR-0005) runs background work in the worker process. Model calls go to
Claude through one client that one setting points at the Anthropic API or at Bedrock
(`web/src/lib/readings/anthropic/client.ts`). The editions differ through ports (ADR-0003,
ADR-0004).

Agent text and tool results come from trace content, scorer outputs and Slack. That content is
untrusted.

## Decision

**The agents' tools are the MCP operations.** An agent run builds its toolset from the same
registry that serves MCP, through the Ratel SDK catalog (`ToolCatalog` with the capability tools
`searchCapabilities` and `invokeTool`, as Vercel AI SDK tools). The flags, the scope and the
caller's identity decide which operations are in the toolset. An operation that is off for the
caller is absent: the agent never sees it. A new platform operation is an agent tool with no more
work. Secret params never reach the model input or the stored messages.

**Each tool has a risk class: `read`, `propose` or `act`.** `mutates` gives it: an operation that
does not change state is `read`, one that changes state is `act`. A `read` call dispatches. An
`act` call dispatches only with a consent token: an accepted proposal, or an explicit command of a
person in the thread. Without one it returns a structured refusal and does not dispatch. There is
no auto-act.

**A proposal is an operation call.** A `propose` tool makes a card that holds one operation id and
its params. It changes nothing. A person accepts the card; the platform then dispatches that
operation call, with the agent's identity, and the audit entry records the person who approved it
and the surface.

**The Project Agent acts as a project service identity.** `McpAuthContext` gets a third kind, for
a project agent. It holds the project and its organization. It may run the project-scope
operations of its own project, never another project's and never an organization-scope operation.
Flags resolve for it with actor `project:<id>`, as for a project API key. Accepted proposals run
with this identity too. The User Agent acts with its user's own identity and role.

**A run is a job.** One agent turn is one `agent_run` job in the queue, in the worker process. A
message to a thread enqueues a run for that thread unless one is in progress. Between model steps
the run reads the new messages of the thread, acknowledges each one at once, and then steers or
queues. Threads, messages (author human, agent or system, with tool-call parts) and usage records
are tables of the `agents` module. A run that dies leaves its thread failed; a new message
restarts it.

**The runtime is the Vercel AI SDK.** The `ai` package with the `@ai-sdk/anthropic` and
`@ai-sdk/amazon-bedrock` providers. The provider follows the Claude client's rule, so one setting
decides where customer data goes: `ANTHROPIC_BACKEND=bedrock` selects Bedrock and never reads the
key, and with no backend `ANTHROPIC_API_KEY` selects the Anthropic API. A self-hosted deployment
brings its own key. Each run uses a cheap model for routine steps and a strong model for steps
that need judgment (`AGENTS_CHEAP_MODEL`, `AGENTS_STRONG_MODEL`). `@ai-sdk/otel` is not a
dependency: it pins an exact `ai` version.

**Each run is traced into Ratel and metered.** A run has one `invoke_agent` root span that goes to
Ratel's own project, and the thread stores the trace link. Each model call writes one usage record:
the organization, the user when a person started the work (none for proactive work), the agent,
the thread, the model, the tokens and the cost. Before each model call the run reserves the call's
worst case, as `SpendMeter` does for simulations: its input estimated high (three characters a
token) and its whole output cap (each call sets `maxOutputTokens`). It stops when that may pass the
run's budget. The part of the prompt that the step before left in Claude's cache counts at the price
of a cache read, because the worst case would stop a long run with much of its budget not used. When
the cache loses that part early, a run can pass its budget with one step. A run whose budget is held
under another limit (an investigation) keeps the worst case, and so do the edition's caps.

**Limits live in the platform edition, not in core.** Before each model call the run asks the
`EntitlementsPort` for agent budget, with the organization, the user and the call's worst case
(`reserveUsd`), so a cap refuses a call that may pass it. The answer is allowed, or refused with
the cap that refused (organization or user) and the reset time. Needs you, the Agent tab and MCP
show the same state. The open-source
adapter always allows: a self-hosted deployment has no usage limit, and metering stays on. The
Cloud edition keeps the Free tier's weekly budget behind the port.

**The code lives in `web/src/lib/agents/`, at layer L7 beside `mcp`.** The agents call the
operations, and the agent operations call the agents' actions, so the two folders may import each
other.

**The agent is quiet in the rail and loud on the Overview.** The Agent item sits
at the foot of the project rail, right before Settings, not at its head. The member meets the agent
first on the Overview: the open card, then one composer. The Agent page is where a thread
continues, so it is a destination like Settings. Both surfaces use the same composer, with no
model or effort picker: the platform picks the model.

## Consequences

- An operation that the console and MCP have is an agent tool. The risk classes come from
  `mutates`; an operation with the wrong `mutates` gets the wrong class.
- A run never changes state without a person's consent. Prompt injection through trace content
  can at most make a proposal that a person rejects.
- The PA's data boundary is the dispatcher's project check: it cannot read another project. Its
  usage reads (and a project key's) see its own project only.
- A run with a small budget stops earlier than its spend alone would say: the reserved worst case
  of the next call must fit. System routine budgets have that headroom.
- The queue has no cancel and no retry, so a run is not resumed after a crash; the failed thread
  waits for a new message.
- One flag removal (`agents`) turned the whole feature on for everyone (RTL-471).
