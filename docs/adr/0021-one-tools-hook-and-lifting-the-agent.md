# 21. serve(agent) per framework, withRatel, fake(tool, fn), and how to lift the agent out of its app

## Status

Accepted

## Context

Ratel runs an agent in a sandbox to evaluate it: the run request of `protocol/sandbox/v1` sets the
mode of each tool (`simulated`, `recorded`, `live`), and the agent answers with its output and
each tool call. Three things about the agent's tools have to reach Ratel for that loop to work,
and today each one arrives by a different road, or not at all.

- **The modes.** Each adapter of `ratel-ai/ratel-sdk` (branch `feat/sandbox-adapters`, not
  published) exports `sandboxTools()` at `@ratel-ai/<framework>/serve`. It only applies the
  modes. The record frameworks (Vercel AI SDK, Mastra) map onto the shared `withToolModes()` of
  `@ratel-ai/sdk/serve`; OpenAI Agents and LangGraph each rewrap `tool()` with their own copy of
  the fake logic. Python has `ratel_ai.serve.tool()` and `simulate()` for one function at a time.
  eve runs its tools in another process and maps the modes to eve tool stubs.
- **The definitions.** The full definition of a tool (name, description, input schema) reaches
  Ratel only from a `ToolCatalog`, as `ratel.catalog.definition` log events, behind an
  experimental switch. An agent that does not use tool discovery never builds a catalog, so Ratel
  sees its tools only as names: the `gen_ai.tool.definitions` of its model calls, kept as the
  `menu` of each model call (`web/src/lib/ingest/catalogs/telemetry-declared-tools.ts`). The
  simulator answers a `simulate()` fake from Ratel's description of the tool, which it does not
  have for such an agent.
- **The overrides.** A Fix rewrites a description (`set_catalog_override`), and the SDK pulls the
  overrides from `GET /v1/runtime-catalog/overrides` into a `ToolCatalog`, as the searchable
  description. An agent without discovery never applies them, and no eval run can try a Fix's
  description against the baseline.

The eval loop keys everything on the tool name: `ratel.yaml` lists tools by name, the run request
and the fixtures name them, and the eval selection of RTL-408 picks cases by the tools they call.

Most customer agents are not written to be run alone. They are built inside an app: a route
handler creates them, a module reads secrets and opens clients at import, and the functions that
load the context before the model call (the customer profile, the order, a retrieval) call the
outside directly. The core `serve()` of `@ratel-ai/sdk/serve` takes a handler of the run request,
so each customer writes the glue from the run request to their framework's call, and a coding
agent that sets up evals for a person has no written recipe for the refactor and no check that it
worked.

Two earlier drafts of this record wrapped the tools: a list wrapper, then a tool constructor per
framework with a typed `fake` prop. Both put Ratel into the agent's production code, and the
constructor fails on the most common framework: AI SDK's `tool()` never knows its name, because
the name is the key of the record the tool is put in later.

Nothing is published yet: the adapters are release candidates (`0.1.0-rc.0` for eve, OpenAI
Agents and LangGraph; `0.5.0-rc.2` for Mastra; `0.6.0-rc.2` for the Vercel AI SDK), so their
public shape can still change.

ADR [0002](0002-products-and-repositories.md) puts the SDK and the CLI in `ratel-ai/ratel-sdk`,
and ADR [0007](0007-sdk-wire-contracts.md) has the SDK own the wire contracts. This record sits
here because it fixes the contract between Ratel's eval loop (this repository: the eval runner,
the setup guide, the MCP operations) and the adapters; the code it decides lands in `ratel-sdk`.

## Decision

### Three exports per framework package

Each adapter package exports the same three names (Python in snake case):

- **`serve(agent, { fakes })`**, the eval entry. It takes what the framework treats as the agent,
  and runs it for each run request of the core `serve()` (the run contract does not change). It
  turns the standard input (`{ messages }` or `{ message }`) into the framework's call, returns
  the output, the usage and the tool calls, carries the run's `traceparent`, flushes telemetry,
  and wraps the agent's tools with the run's modes and description overrides. It sends the
  agent's catalog (below) and lists it as `declaredTools` in each run response.
- **`withRatel(agent)`** (`with_ratel(agent)`), optional, for production. It returns the same
  type it was given and sends the agent's catalog, so Ratel has the full definitions of an agent
  that never runs in a sandbox. It takes no fakes.
- **`fake(tool, fn)`**, the fake of one tool, for `serve`'s `fakes`. `fn` is a function of the
  tool's input that returns its output (or a promise of it), or a fixed output. `fake("name", fn)`
  names a tool the code does not hold (an MCP server's).

The logic stays in the core (`@ratel-ai/sdk`, `ratel_ai`): the modes, the overrides, the catalog,
the standard input and the run response. Each package maps its framework onto it: what its agent
is, where its tools come together, how to wrap the function that runs a tool, how to set a
description. That mapping (`ratelTools(tools, adapter)` in the core) is internal, for adapter
authors. `ratel(config).adaptTo(...)` and each package's existing adapter object do not change.

### What `serve` takes, per framework

| Framework | Package | `serve` takes | The agent's name | `fake(tool, fn)` typed from |
|---|---|---|---|---|
| Vercel AI SDK | `@ratel-ai/vercel-ai-sdk` | a `ToolLoopAgent`, or a function of `{ messages, params }` that calls `generateText` / `streamText` | the agent's `id`, or the `agent` option | `InferToolInput` / `InferToolOutput` of the tool |
| Mastra | `@ratel-ai/mastra` | an `Agent` | its `name` | the tool's `inputSchema` and `outputSchema` |
| OpenAI Agents | `@ratel-ai/openai-agents`, `ratel_ai_openai_agents` | an `Agent` (run with `run()` / `Runner.run`) | its `name` | TS: `parameters` and what `execute` returns; Python: untyped |
| LangGraph | `@ratel-ai/langgraph`, `ratel_ai_langgraph` | a compiled graph | the `agent` option | TS: the tool's `schema`; Python: untyped (`StructuredTool` keeps no types) |
| Pydantic AI | `ratel_ai_pydantic_ai` | an `Agent` | its `name`, or the `agent` option | the tool function's signature (ParamSpec) and return type |
| Claude Agent SDK | `@ratel-ai/claude-agent-sdk`, `ratel_claude_agent_sdk` (module of `ratel-ai-claude-agent-sdk`) | the `query()` options | the `agent` option | the zod shape of an in-process SDK MCP tool |
| eve | `@ratel-ai/eve` | the eve app (its `serve` is already of this kind) | the eve agent's name | the tool's input schema; a fake becomes an eve tool stub |

`params` of the run request reach the framework where it has a place for them: the call options
of a `ToolLoopAgent` (its `callOptionsSchema`), the function form's argument, the deps of a
Pydantic AI run.

### Before and after, per framework

The agent's own code does not change. The eval entry is a new file that `ratel.yaml` names and
`ratel init` writes (`ratel.serve.ts` in TypeScript, `ratel_entry.py` in Python); it is the only
place with fakes. The examples serve the agent object for brevity; after the lift (below) the
entry serves what the factory builds from its dependencies: `serve(createAgent(deps), { fakes })`
(Python: `serve(create_agent(deps), fakes=[...])`), as `ratel init` writes it and the New sandbox
prompt says. In every framework a fake takes the tool object (`fake(tool, fn)`); a fake by name
is only for a tool the code does not hold or a context function.

**Vercel AI SDK.**

```ts
// before: src/agent.ts, unchanged
export const supportAgent = new ToolLoopAgent({
  id: "support",
  model,
  instructions,
  tools: { refundOrder, lookupOrder },
});

// after: ratel.serve.ts
import { fake, serve } from "@ratel-ai/vercel-ai-sdk";
import { supportAgent } from "./src/agent";
import { refundOrder } from "./src/tools";

serve(supportAgent, {
  fakes: [fake(refundOrder, ({ orderId }) => ({ orderId, status: "refunded" }))],
});
```

An agent that calls `generateText` itself is served as a function: `serve(({ messages, params })
=> generateText({ model, tools: withRatel(tools, { agent: "support" }), messages }), { fakes })`.
Inside a run, `withRatel` applies the run's modes and the fakes that `serve` was given.

**Mastra.**

```ts
// before: src/mastra/agents/support.ts, unchanged
export const supportAgent = new Agent({ name: "support", model, instructions, tools: { refundOrder } });

// after: ratel.serve.ts
import { fake, serve } from "@ratel-ai/mastra";
serve(supportAgent, { fakes: [fake(refundOrder, ({ orderId }) => ({ orderId, status: "refunded" }))] });
```

**OpenAI Agents.**

```ts
// before, unchanged
export const supportAgent = new Agent({ name: "support", instructions, tools: [refundOrder], mcpServers: [github] });

// after: ratel.serve.ts
import { fake, serve } from "@ratel-ai/openai-agents";
serve(supportAgent, {
  fakes: [
    fake(refundOrder, ({ orderId }) => ({ orderId, status: "refunded" })),
    fake("search_issues", []), // a tool of the MCP server, by name
  ],
});
```

In Python, `serve(support_agent, fakes=[fake(refund_order, lambda args: {...})])` of
`ratel_ai_openai_agents`. `with_ratel(agent)` returns a clone of the agent whose tools are wrapped
and whose MCP servers sit behind a proxy server that applies the modes.

**LangGraph.**

```python
# before, unchanged
tools = [refund_order, lookup_order]
graph = build_graph(model.bind_tools(tools), ToolNode(tools))

# after: ratel_entry.py
from ratel_ai_langgraph import fake, serve, with_ratel

tools = with_ratel([refund_order, lookup_order], agent="support")
serve(build_graph(model.bind_tools(tools), ToolNode(tools)), fakes=[fake(refund_order, lambda args: {"status": "refunded"})])
```

The graph's tools come together in the list the code passes to `bind_tools` and `ToolNode`, so
`with_ratel(tools, agent=...)` wraps that list (with tools from `langchain-mcp-adapters`), and
`serve(graph)` runs the compiled graph.

**Pydantic AI.**

```python
# before: support/agent.py, unchanged
support_agent = Agent(model, name="support", tools=[refund_order], toolsets=[github_mcp])

# after: ratel_entry.py
from ratel_ai_pydantic_ai import fake, serve
from support.agent import refund_order, support_agent

serve(support_agent, fakes=[fake(refund_order, lambda order_id: {"order_id": order_id, "status": "refunded"})])
```

`with_ratel(agent)` returns a `WrapperAgent` (the pattern of `TemporalAgent`) over all the
agent's toolsets, so `@agent.tool` tools, `tools=` and MCP servers are covered without changing
the agent's code.

**Claude Agent SDK.**

```ts
// before, unchanged
export const options: Options = { mcpServers: { shop: createSdkMcpServer({ name: "shop", tools: [refundOrder] }) } };
for await (const message of query({ prompt, options })) { /* … */ }

// after: ratel.serve.ts
import { fake, serve } from "@ratel-ai/claude-agent-sdk";
serve(options, {
  agent: "support",
  fakes: [fake(refundOrder, ({ orderId }) => ({ content: [{ type: "text", text: `refunded ${orderId}` }] }))],
});
```

Only the in-process SDK MCP tools take a fake. Built-in tools (`Bash`, `Read`, …) and external MCP
servers run in the `claude` process, and a `PreToolUse` hook cannot answer in their place: a run
sets each of them `live` or denied, through the hooks the package already has (`ratelHooks()`).

**eve.** `@ratel-ai/eve` already serves the eve app for a run and maps fakes to eve tool stubs; it
takes the same name and the same `fakes` option, and keeps driving `eve start` inside the image.

### Fakes live only in the eval entry

A fake is never in production code: it is in `serve`'s `fakes`, or, for eve, in `ratel.fakes.json`
next to `ratel.yaml` (`ratel init` writes one `null` per tool, to replace with the fake answer). `fake(tool, fn)` takes the tool object, and the package finds its name where the
agent's tools come together (the key of the record, the tool's `name`, the function's name), so a
fake never repeats a name the code already has. It is typed from the tool where the framework
keeps the types (the table above); a fake of the wrong shape fails `tsc` or mypy. Tools that the
code does not hold (an MCP server's) take a fake by name, untyped: a plain value becomes one text
content block. An agent with no framework package serves a handler with the core `serve(run)` and
wraps each tool with `tool(name, { execute, fake })` of `@ratel-ai/sdk/serve`; there the fake sits
next to the tool, in the entry.

A tool with no fake answers in mode `simulated` from `simulate()`: Ratel's simulator answers from
the tool's definition in the agent's catalog, or from a recorded call with the same arguments.
Outside Ratel's sandbox (no `RATEL_BASE_URL`), a simulated call with no fake fails with `no_fake`,
as today. A run can also set a tool `recorded`, and it answers from the run's fixtures.

### What a wrapped tool does

1. **Applies the modes.** Inside a run, each call answers in the mode the request sets, with the
   same rules as `tool()` of `@ratel-ai/sdk/serve`: `simulated` from the fake, `recorded` from
   the fixture (`no_fixture` without one), `live` from the real function. Each call goes in the
   run response with its mode. Outside a run, the tool runs as before.
2. **Applies overrides.** A run request may carry a description per tool, in an additive field of
   the tool setting (`tools.<name>.description`). An eval runner arm that tries a Fix is not built
   yet: when it is, it sets the field for that arm and leaves it out for the baseline. `serve` wraps the agent's tools for each run, so the
   model sees that text for that run only. A framework that cannot change a description fails
   the run with `override_unsupported`. Outside a run there is no override: a Fix reaches
   production through its pull request.

### The catalog is per agent

There is no process-wide registry. `serve` and `withRatel` read every tool of the agent where its
tools come together (a record, a list, toolsets, decorator tools, MCP servers through
`list_tools`), with name, description and input schema, and send them as the agent's catalog:

- as the `ratel.catalog.definition` log events that a `ToolCatalog` emits today (the same wire,
  ADR 0007), with the agent's name, at the first run (or the first call through `withRatel`) and
  again when the catalog's content hash changes, never at import. It does not depend on the
  content-capture switch: a definition is code, not conversation;
- in `declaredTools` of each run response, so a sandbox with no telemetry exporter still declares
  its tools. The eval runner does not read the field yet; `ratel doctor` does.

The agent's name comes from the agent object (`id`, `name`) or an `agent` option. Two agents in
one process are two catalogs. The `gen_ai.tool.definitions` of each model call keep giving the
names the model saw; the eval joins them on the name.

**The name of a tool is the name the model sees**: the key of a record (Vercel AI SDK, Mastra),
the `name` of a tool object (OpenAI Agents, Claude Agent SDK, LangChain, eve), the function's name
(Pydantic AI). That one name is the catalog id, the name in `ratel.yaml`, the run request, the
fixtures, the run response, the traces and the eval selection.

### Why not a tool constructor with `fake`

The previous draft re-exported each framework's tool constructor with a `fake` prop. It is
dropped:

- AI SDK's `tool()` never knows its name: the name is the record key, given later. A tool built
  with a fake still needed a second call to be named, and a tool used without it ran unhooked.
- The fake sat in production code, next to the real function, for every tool.
- It covered only the tools the developer constructs; MCP tools and toolkits needed a second,
  list-shaped API anyway.

`serve(agent)` reads the tools where the framework puts them together, so it names every tool,
covers MCP tools with the same call, and keeps the fakes in the entry.

### Discovery through the existing API

This API has no discovery option. An agent that wants tool discovery keeps the existing
`ratel(config).adaptTo(aiSdk())` and `r.tools.register(...)`. Tools served by Ratel are out of
scope of this record.

### Context functions that are not tools

A function that the agent's code calls on its own (not the model) and that reaches the outside,
such as loading the customer profile before the prompt, a retrieval or a memory read, is wrapped
with the core's function wrapper, `tool(name, { execute })` of `@ratel-ai/sdk/serve` (Python:
`tool(name, execute)` of `ratel_ai.serve`), in the same modes. Its fake is in the entry, by name:
`fake("load_profile", () => profile)`. Its calls go in the run response, and `ratel.yaml` lists it
under `tools` like any tool. It is not in the catalog, because the model never sees it.

### Process-based runtimes

Some runtimes run the tools in another process: eve runs them in its own server, and the Claude
Agent SDK runs its built-in tools and external MCP servers through the `claude` process. The duties
stay the same; how an adapter meets them is its own business, behind the same contract. eve maps
fakes to eve tool stubs, and a description override is not supported until eve lets a session
change one: when the eval runner gets a Fix arm (not built yet), it must refuse it for such a
sandbox with a clear error instead of running it unchanged. Ratel's side does not know which runtime it runs: it sends the run request
and reads the run response.

### Lifting the agent out of its app

The setup guide (`evals_setup_guide`, its HTTP route and `ratel guide`) carries one recipe that a
coding agent follows to make an agent runnable on its own:

1. **Ask first.** List the files the lift changes and what changes in each, and get the
   person's consent before refactoring.
2. **A factory with injected dependencies.** `createAgent(deps)` (Python: `create_agent(deps)`)
   builds the agent from the model, the clients and the settings it is given, and reads no
   environment variable and opens no connection itself. The app and the eval entry both call it.
3. **No side effects at import.** Importing the agent's modules reads no secret, opens no
   connection, starts no server and calls no network; that moves into the app's start-up or into
   `deps`.
4. **Context functions with the modes.** Each function the code calls on its own that reaches the
   outside is wrapped with `tool(name, { execute })` and listed under `tools` in `ratel.yaml`.
5. **The eval entry.** In its own file, `serve(createAgent(deps), { fakes })` from the agent's
   framework package, with a `fake(tool, fn)` for each tool and context function. `ratel.yaml`
   names it, and `ratel init` writes both.
6. **Prove it.** `ratel doctor` passes in `simulated` mode without the app's secrets.

`withRatel(agent)` in the app is optional: it sends the agent's catalog from production.

The agent following the recipe never asks for the value of a secret: it names the environment
variables, and the person sets them in the console. The text of the recipe lives in one file of
this repository (`web/src/lib/views/evals/lift-recipe.ts`), and ships also as a skill file that
`ratel init` writes into the customer's repository, at `.claude/skills/ratel-lift/SKILL.md`. The
setup guide route serves that file: `GET /api/v1/evals/setup-guide?skill=ratel-lift`.

`ratel doctor` gets one more check, **`run`**: it starts the eval entry locally (as `ratel run`
does) with the secrets of `ratel.yaml` unset, sends one run request with every tool `simulated`,
and passes when the run answers 200, no call fails with `no_fake` or runs `live`, and every tool
that `ratel.yaml` lists either appears in `declaredTools` or is a context function the run
called. The existing static checks (port, context, secrets, fakes, traces) stay.

### What changes in the adapters before publish

Each package exports `serve`, `withRatel` and `fake` at its root, and `sandboxTools()` and the
`/serve` subpath go away. The package roots load no native code, so a slim image and a platform
with no prebuilt binary can use them; a package-layout test checks each root. The protocol gains
two optional fields, both additive (ADR 0007): `description` in a tool setting of the run request,
and `declaredTools` in the run response. The CLI gains the `run` check of `ratel doctor`, and
`ratel init` writes the eval entry as `serve(agent, { fakes })` from the framework's package, and
the skill file.

## Consequences

- The agent's production code does not change for evals: the eval entry is one new file, and the
  fakes live there. `withRatel` is one optional line for an agent that never runs in a sandbox.
- Every tool is named the way the model sees it, MCP tools included, because `serve` reads the
  tools where the framework puts them together.
- An eval run will be able to try a Fix's description against the baseline in the same sandbox
  image, with no rebuild: the description travels in the run request, and `serve` wraps the tools
  per run. The adapters carry the field now; the runner arm that sets it is still to build.
- Ratel gets the full definitions per agent, without tool discovery and without a process-wide
  registry; two agents in one process stay two catalogs.
- A fake of the wrong shape fails at compile time where the framework keeps types. In OpenAI
  Agents and LangChain for Python and for MCP tools, fakes are untyped.
- The adapters stay thin over one core, so a new framework is a `serve`, a `withRatel`, a `fake`
  and their tests, and the modes behave the same everywhere.
- Claude Agent SDK's built-in tools and external MCP servers cannot be faked: they run `live` or
  are denied.
- Process-based runtimes meet the contract their own way, and some may not support every duty
  (eve and overrides). The eval runner, once it has a Fix arm, must say so instead of running it
  unchanged.
- A coding agent can lift an agent with the person's consent by following one text, and prove it
  with `ratel doctor` without the app's secrets.
