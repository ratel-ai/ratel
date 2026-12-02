# 18. Tools with a typed fake, one core, and how to lift the agent out of its app

## Status

Proposed

## Context

Ratel runs an agent in a sandbox to evaluate it: the run request of `protocol/sandbox/v1` sets the
mode of each tool (`simulated`, `recorded`, `live`), and the agent answers with its output and
each tool call. Three things about the agent's tools have to reach Ratel for that loop to work,
and today each one arrives by a different road, or not at all.

- **The modes.** Each adapter of `ratel-ai/ratel-sdk` (branch `feat/sandbox-adapters`, not
  published) exports `sandboxTools()` at `@ratel-ai/<framework>/serve`. It only applies the
  modes. The record frameworks (Vercel AI SDK, Mastra) map onto the shared `withToolModes()` of
  `@ratel-ai/sdk/serve`; OpenAI Agents and LangGraph each rewrap `tool()` with their own copy of
  the fake logic. Python has `ratel_ai.serve.tool()` and `simulate()` for one function at a time,
  and no hook for a set of tools. eve runs its tools in another process and maps the modes to eve
  tool stubs.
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
The adapters do not agree on that name: the record frameworks use the key, the list frameworks
use the tool's `name`.

Most customer agents are not written to be run alone. They are built inside an app: a route
handler creates them, a module reads secrets and opens clients at import, and the functions that
load the context before the model call (the customer profile, the order, a retrieval) call the
outside directly. `serve()` cannot run such an agent without a refactor, and a coding agent that
sets up evals for a person has no written recipe for that refactor and no check that it worked.

Nothing is published yet: the adapters are release candidates (`0.1.0-rc.0` for eve, OpenAI
Agents and LangGraph; `0.5.0-rc.2` for Mastra; `0.6.0-rc.2` for the Vercel AI SDK), so their
public shape can still change.

ADR [0002](0002-products-and-repositories.md) puts the SDK and the CLI in `ratel-ai/ratel-sdk`,
and ADR [0007](0007-sdk-wire-contracts.md) has the SDK own the wire contracts. This record sits
here because it fixes the contract between Ratel's eval loop (this repository: the eval runner,
the setup guide, the MCP operations) and the adapters; the code it decides lands in `ratel-sdk`.

## Decision

### A tool constructor with a typed `fake`, per framework

Each adapter package re-exports its framework's own tool constructor with one more, optional
prop: **`fake`**, typed from the tool itself. Everything else is the framework's signature, and the
result is the framework's own tool type, so it goes where it went before. A developer swaps one
import:

```ts
import { generateText } from "ai";
import { tool } from "@ratel-ai/vercel-ai-sdk"; // was: import { tool } from "ai"
import { z } from "zod";

const refundOrder = tool({
  description: "Refunds an order.",
  inputSchema: z.object({ orderId: z.string() }),
  execute: async ({ orderId }) => payments.refund(orderId), // Promise<{ orderId: string; status: string }>
  fake: ({ orderId }) => ({ orderId, status: "refunded" }), // input and output follow the tool
});

const { text } = await generateText({ model, tools: { refundOrder }, prompt: input.message });
```

```python
from ratel_ai_pydantic_ai import Tool  # was: from pydantic_ai import Tool

def refund_order(order_id: str) -> dict[str, str]:
    """Refunds an order."""
    return payments.refund(order_id)

refund = Tool(refund_order, fake=lambda order_id: {"order_id": order_id, "status": "refunded"})
agent = Agent(model, tools=[refund])
```

`fake` is a function of the tool's input that returns the tool's output (or a promise of it), or a
fixed output. A fake of the wrong shape does not compile (TypeScript) or type-check (mypy).
`simulate()` is a fake like any other. Each constructor is thin: it hands the framework's tool and
its `fake` to one function of the core (`@ratel-ai/sdk/tools`, `ratel_ai.tools`), which does the
work below.

| Framework | Constructor | Package | `fake` typed from |
|---|---|---|---|
| Vercel AI SDK | `tool` | `@ratel-ai/vercel-ai-sdk` | `inputSchema`, and what `execute` returns |
| Mastra | `createTool` | `@ratel-ai/mastra` | `inputSchema`, `outputSchema` |
| OpenAI Agents | `tool` | `@ratel-ai/openai-agents` | `parameters`, and what `execute` returns |
| Claude Agent SDK | `tool` | `@ratel-ai/claude-agent-sdk` | the input schema, a `CallToolResult` |
| LangChain, LangGraph | `tool` (TS), `@tool` (Python) | `@ratel-ai/langgraph`, the LangChain adapter | `schema`, and what the function returns |
| Pydantic AI | `Tool`, `@tool` | the Pydantic AI adapter (`ratel_ai_pydantic_ai`) | the function's signature and return type |
| eve | `defineTool` | `@ratel-ai/eve` | the tool's input schema; the fake becomes an eve tool stub |

**The name of a tool is the name the model sees**: the key of a record (Vercel AI SDK, Mastra),
the `name` of a tool object (OpenAI Agents, Claude Agent SDK, LangChain, eve), the function's name
(Pydantic AI). That one name is the catalog id, the name in `ratel.yaml`, the run request, the
fixtures, the run response, the traces and the eval selection. A constructor has no option to
rename a tool.

### What a hooked tool does

1. **Applies the modes.** Inside a run of `serve()`, each call answers in the mode the request
   sets, with the same rules as `tool()` of `@ratel-ai/sdk/serve`: `simulated` from the fake
   (`no_fake` without one), `recorded` from the fixture (`no_fixture` without one), `live` from
   the real function. Each call goes in the run response with its mode. Outside a run, the tool
   runs as before.
2. **Applies overrides.** A run request may carry a description per tool, in an additive field
   of the tool setting (`tools.<name>.description`); the eval runner sets it for the arm that tries
   a Fix, and leaves it out for the baseline. The model sees that text for that run only: the
   hooked tool's description reads the run. A framework that copies the description when the
   tool is built gets it from a tool built inside the run (see the recipe); one that cannot change
   it fails the run with `override_unsupported`. Outside a run there is no override: a Fix
   reaches production through its pull request.
3. **Declares its definition** (name, description, input JSON schema) through the registry below.

### How the definitions reach Ratel

- **The registry.** Each hooked tool goes into an in-memory registry of the process when it is
  built. Building a tool does no I/O, and importing a module that builds tools sends nothing.
- **Catalog definition events.** When telemetry is set up, the SDK sends each definition in the
  registry once per process and content hash, as the `ratel.catalog.definition` log events that a
  `ToolCatalog` emits today (the same wire, ADR 0007). It does not depend on the content-capture
  switch: a definition is code, not conversation.
- **The run response.** `serve()` lists the registry in an additive field of each run response,
  `declaredTools`, so a sandbox with no telemetry exporter still declares its tools to the eval
  run.
- **The traces.** The `gen_ai.tool.definitions` of each model call keep giving the names the
  model saw; the eval joins the three on the name.

### Tools the developer does not construct

Tools that come from somewhere else (an MCP server, a toolkit, a LangChain class tool) go through
the core's **`ratelTools(tools, adapter, { fakes })`** (TS) or **`ratel_tools(tools, adapter,
fakes=...)`** (Python). The adapter is the framework's existing adapter object, the one
`adaptTo()` already takes: it gains the mapping (read a tool's name, description and schema, wrap
the function that runs it, set its description) additively, and `adaptTo(aiSdk())` does not
change. The result has the type it was given; `fakes` is keyed by the tool names (the record's
keys, or each tool's literal `name`), and each fake is typed from its tool. The tools go the same
path as a constructed tool: the modes, the overrides and the registry.

```ts
import { ratelTools } from "@ratel-ai/sdk/tools";
import { aiSdk } from "@ratel-ai/vercel-ai-sdk";
import { experimental_createMCPClient as createMCPClient } from "ai";

const github = await createMCPClient({ transport });
const tools = ratelTools(await github.tools(), aiSdk(), {
  fakes: { search_issues: { content: [{ type: "text", text: "[]" }] } },
});
```

```python
from ratel_ai.tools import ratel_tools
from ratel_ai_pydantic_ai import pydantic_ai

tools = ratel_tools(await github_tools(session), pydantic_ai(), fakes={"search_issues": []})
```

The adapters' package roots load no native code, so a slim image and a platform with no prebuilt
binary can use the constructors and `ratelTools()`; a package-layout test checks each root.
`sandboxTools()` and the `/serve` subpath of the adapters go away before publish. `serve()`,
`tool()` and `simulate()` of `@ratel-ai/sdk/serve` and `ratel_ai.serve` stay as they are.

### Discovery through the existing API

The new API has no discovery option. An agent that wants tool discovery keeps the existing
`ratel(config).adaptTo(aiSdk())` and registers these hooked tools with `r.tools.register(...)` as
they are; search and invoke then go through the same modes, and the content hash keeps the
catalog's definitions from counting twice. Other discovery shapes can come later, in their own
record.

### Context functions that are not tools

A function that the agent's code calls on its own (not the model) and that reaches the outside,
such as loading the customer profile before the prompt or a retrieval, is wrapped with the
existing `tool(name, { execute, fake })` of `@ratel-ai/sdk/serve` (Python: `tool(name, execute,
fake)` of `ratel_ai.serve`). It gets the modes, its calls go in the run response, and `ratel.yaml`
lists it under `tools` like any tool. It is not declared to the catalog, because the model never
sees it.

### Process-based runtimes

Some runtimes run the tools in another process: eve runs them in its own server, and the Claude
Agent SDK runs its built-in tools and external MCP servers through the `claude` process. The
duties stay the same; how an adapter meets them is its own business, behind the same contract.
The core gives every adapter the run's settings (`currentRun()`, the mode and description of each
tool) and the call record (`recordToolCall()`):

- eve's `defineTool` turns the fake into an eve tool stub, `serveEve()` declares the tools that eve
  reports, and a description override is not supported until eve lets a session change one: the
  eval runner refuses a Fix arm for such a sandbox with a clear error instead of running it
  unchanged.
- In the Claude Agent SDK, only the in-process custom tools (the adapter's `tool()`, served
  through `createSdkMcpServer`) take a fake. Built-in tools and external MCP servers are either
  `live` or denied, from a `PreToolUse` hook: a run sets which.

Ratel's side does not know which runtime it runs: it sends the run request and reads the run
response.

### Lifting the agent out of its app

The setup guide (`evals_setup_guide`, its HTTP route and `ratel guide`) carries one recipe that a
coding agent follows to make an agent runnable on its own:

1. **Ask first.** List the files the lift changes and what changes in each, and get the
   person's consent before refactoring.
2. **A factory with injected dependencies.** `createAgent(deps)` (Python: `create_agent(deps)`)
   builds the agent from the model, the clients and the settings it is given, and reads no
   environment variable and opens no connection itself. The app and the sandbox entry both call
   it.
3. **No side effects at import.** Importing the agent's modules reads no secret, opens no
   connection, starts no server and calls no network; that moves into the app's start-up or into
   `deps`.
4. **The tools hook on the tools.** Each tool the agent defines is built with its adapter's
   constructor and a `fake` (`tool` of `@ratel-ai/vercel-ai-sdk`, `Tool` of the Pydantic AI
   adapter, …). Tools it does not construct (an MCP server, a toolkit) go through
   `ratelTools(tools, adapter, { fakes })` (Python: `ratel_tools(tools, adapter, fakes=...)`).
   Every tool has a fake.
5. **Context functions with the modes.** Each function the code calls on its own that reaches
   the outside is wrapped with `tool()`, has a fake, and is listed under `tools` in `ratel.yaml`.
6. **A sandbox entry.** In its own file, the entry builds the agent inside each run:
   `serve(async ({ input, params }) => (await createAgent(depsFor(params))).reply(input))`.
   `ratel.yaml` names it, and `ratel init` writes both.
7. **Prove it.** `ratel doctor` passes in `simulated` mode without the app's secrets.

The agent following the recipe never asks for the value of a secret: it names the environment
variables, and the person sets them in the console. The text of the recipe lives in one file of
this repository (`web/src/lib/views/evals/lift-recipe.ts`).

The recipe ships also as a skill file that `ratel init` writes into the customer's repository, at
`.claude/skills/ratel-lift/SKILL.md`, generated from the same source as the guide.

`ratel doctor` gets one more check, **`run`**: it starts the sandbox locally (as `ratel run`
does) with the secrets of `ratel.yaml` unset, sends one run request with every tool `simulated`,
and passes when the run answers 200, no call fails with `no_fake` or runs `live`, and every tool
that `ratel.yaml` lists either appears in `declaredTools` or is a context function the run
called. The existing static checks (port, context, secrets, fakes, traces) stay.

### What changes in the existing adapters before publish

| Adapter | Changes |
|---|---|
| `@ratel-ai/vercel-ai-sdk` | `tool` (AI SDK's `tool` plus `fake`) at the root replaces `sandboxTools()` at `/serve`, which goes away. `aiSdk()` gains the mapping for `ratelTools()`: a record of AI SDK `Tool`s, the key is the name, `description`, the JSON schema of `inputSchema`; it wraps `execute`; an override sets `description`; a tool with no `execute` passes through undeclared. `adaptTo(aiSdk())` does not change. The root stops loading the native engine at import: `aiSdk()` takes its constants and `isInvokeToolError` from a native-free module of `@ratel-ai/sdk`. |
| `@ratel-ai/mastra` | `createTool` with `fake` at the root replaces `sandboxTools()`. `mastra()` gains the mapping, over a record of Mastra tools: the key is the name, the JSON schema of `inputSchema`, it wraps `execute`, an override sets `description`. Same native-free root. |
| `@ratel-ai/openai-agents` | `tool` with `fake` at the root replaces `sandboxTools()` and its own copy of the fake logic. The package's adapter object gains the mapping: it wraps `invoke`, reads `name`, `description` and `parameters`, and sets `description` for an override. A refused call (`no_fake`, `no_fixture`) still answers the model with the error. Hosted tools pass through, undeclared. |
| `@ratel-ai/langgraph` | `tool` with `fake` at the root replaces `sandboxTools()` and its own copy of the fake logic. The adapter object gains the mapping: it wraps `_call`, reads `name`, `description` and the JSON schema of `schema`, and sets `description` for an override; a class tool goes through `ratelTools()`. The schema still checks the input first. |
| `@ratel-ai/eve` | `defineTool` with `fake` replaces the hand-written `ratel.fakes.json` entries: the fake becomes an eve tool stub. `serveEve()` keeps the stubs, and gains the declaration (the tools eve reports go in `declaredTools`) and the refusal of a description override. `ratelSandbox()` and `ratel-eve` stay. |
| `ratel_ai` (Python) | `ratel_ai.tools` holds the core: the single-tool function, the registry and `ratel_tools(tools, adapter, fakes=...)`, on top of `ratel_ai.serve.tool()`, which stays. Framework constructors (Pydantic AI first) follow in their adapters. |

The protocol gains two optional fields, both additive (ADR 0007): `description` in a tool setting
of the run request, and `declaredTools` in the run response. The CLI gains the `run` check of
`ratel doctor`, and `ratel init` writes the skill file and wires `ratelTools(tools, adapter)` in
place of `sandboxTools()`.

## Consequences

- A customer swaps one import, the same way in every framework, and Ratel gets
  the full definitions without tool discovery. The eval loop, the simulator and the Fixes work for
  an agent that only sends traces and runs in a sandbox.
- An eval run can try a Fix's description against the baseline in the same sandbox image, with
  no rebuild: the description travels in the run request.
- The adapters become thin constructors and mappings over one core, so a new framework is a
  constructor, a mapping and their tests, and the modes behave the same everywhere. A fake of the
  wrong shape fails at compile time. The shared core and its tests in both
  languages come first (RTL-892).
- The tool name the model sees is the only name. A customer who renamed tools between the model
  and their code loses that freedom; in return the name in the traces is the name in the eval.
- A per-run override reaches the model only when the agent is built inside the run. An agent
  built once at start-up runs the baseline description, and `ratel doctor` cannot tell; the lift
  recipe asks for the factory for that reason.
- Process-based runtimes meet the contract their own way, and some may not support every duty
  (eve and overrides). The eval runner says so instead of running a Fix arm unchanged.
- The adapters' package roots must stay free of the native engine; the package-layout tests hold
  the line. Discovery stays the existing `adaptTo()` path, and the catalog API is untouched.
- A coding agent can lift an agent with the person's consent by following one text, and prove it
  with `ratel doctor` without the app's secrets.
