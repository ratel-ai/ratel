# 18. One tools hook in the core, and how to lift the agent out of its app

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

### One hook, in the core

There is one hook for a set of tools, and it lives only in the core: **`ratelTools(tools,
adapter, options)`** from `@ratel-ai/sdk/tools` in TypeScript, and **`ratel_tools(tools, adapter,
options)`** from `ratel_ai.tools` in Python. It is the only call a customer adds to their tools, in
the sandbox and in production.

```ts
import { ratelTools } from "@ratel-ai/sdk/tools";
import { aiSdkTools } from "@ratel-ai/vercel-ai-sdk/tools";

const tools = ratelTools({ lookupOrder, refundOrder }, aiSdkTools, { fakes });
```

- **The adapter is an argument.** An adapter package exports a mapping, not a hook: how to read a
  tool's name, description and input schema, how to wrap the function that runs it, and how to
  set its description. In TypeScript the mapping is a value of type `ToolsAdapter<T>` at the
  `/tools` subpath of each adapter package (`aiSdkTools`, `mastraTools`, `openAiAgentsTools`,
  `langGraphTools`). In Python it is a `ToolsAdapter` object; plain functions need none, and
  `ratel_tools(tools)` uses the function mapping by default.
- **The hook returns the tools in the framework's own shape**: a record stays a record, a list
  stays a list, and each tool keeps its class.
- **The core and the mappings load no native code.** `@ratel-ai/sdk/tools` and the adapters'
  `/tools` subpaths load Node built-ins (the Python standard library) and the core only, so a
  slim image and a platform with no prebuilt binary can use them.
- **Discovery is opt-in.** `options.discovery` takes a `ratel(config)` instance. With it, the
  hook also registers the hooked tools in that instance's catalog through its existing
  `tools.register(...)`, so search and invoke go through the same modes. Without it, nothing
  loads the engine. The catalog API (`ratel(config)`, `adaptTo(adapter)`, `ToolCatalog`) does not
  change.
- `sandboxTools()` and the `/serve` subpath of the adapters go away before publish.
  `serve()`, `tool()`, `withToolModes()` and `simulate()` stay as they are.

**The name of a tool is the name the model sees**: the key of a record (Vercel AI SDK, Mastra),
the `name` of a tool object (OpenAI Agents, LangGraph, eve), the key of a Python mapping or the
function's `__name__`. That one name is the catalog id, the name in `ratel.yaml`, the run request,
the fixtures, the run response, the traces and the eval selection. An adapter has no option to
rename a tool.

### What it does

`ratelTools(tools, adapter, options)` does three things for each tool, and a fourth only on
request.

1. **Declares.** It reads the full definition (name, description, input JSON schema) and declares
   it to Ratel once per process and content hash, as the `ratel.catalog.definition` log events
   that a `ToolCatalog` emits today (the same wire, ADR 0007; no new path). Declaring is on by
   default when telemetry is set up, and `declare: false` turns it off. It does not depend on the
   content-capture switch: a definition is code, not conversation. Inside a run, the run response
   also lists the definitions in an additive field, `declaredTools`, so a sandbox with no
   telemetry exporter still declares its tools to the eval run.
2. **Applies the modes.** Inside a run of `serve()`, each call answers in the mode the request
   sets, with the same rules as `tool()`: `simulated` from the fake (`no_fake` without one),
   `recorded` from the fixture (`no_fixture` without one), `live` from the real function. Each
   call goes in the run response with its mode. Outside a run, the tool runs as before. Fakes
   come from `options.fakes`, by tool name, or from `ratel.fakes.json`; `simulate()` is a fake
   like any other.
3. **Applies overrides.** A run request may carry a description per tool, in an additive field
   of the tool setting (`tools.<name>.description`); the eval runner sets it for the arm that tries
   a Fix, and leaves it out for the baseline. The hook sets that text as the description the
   model sees, for that run only. This needs the agent built inside the run (see the recipe), so
   the hook reads the run when it is called. Outside a run, the hook applies the description
   overrides that Ratel serves only with `overrides: "pull"`: it reads
   `GET /v1/runtime-catalog/overrides` once at start and then follows its ETag. The default
   outside a run is no override: a Fix reaches production through its pull request.
4. **Discovery is opt-in.** Without `options.discovery`, the hook never builds a catalog, never
   loads the engine and never adds the search tools. With a `ratel(config)` instance, it registers
   the hooked tools in that instance's catalog; the catalog declares the same definitions, and the
   content hash keeps them from counting twice.

### Context functions that are not tools

A function that the agent's code calls on its own (not the model) and that reaches the outside,
such as loading the customer profile before the prompt or a retrieval, is wrapped with the
existing `tool(name, { execute, fake })` (TS) or `tool(name, execute, fake)` (Python). It gets the
modes, its calls go in the run response, and `ratel.yaml` lists it under `tools` like any tool.
It is not declared to the catalog, because the model never sees it. There is no second hook for
it.

### Process-based runtimes

Some runtimes run the tools in another process: eve runs them in its own server, and the Claude
Agent SDK runs its built-in tools and external MCP servers through the `claude` process. The
three duties stay the same; how an adapter meets them is its own business, behind the same
contract. The core gives every adapter the run's settings (`currentRun()`, the mode and
description of each tool) and the call record (`recordToolCall()`), and an adapter maps them onto
what its runtime offers:

- eve maps the modes to eve tool stubs (as today), declares the tools that eve reports, and does
  not support a description override until eve lets a session change one: the eval runner
  refuses a Fix arm for such a sandbox with a clear error instead of running it unchanged.
- The Claude Agent SDK applies `ratelTools()`, with its mapping, to the tools of an in-process
  MCP server (`createSdkMcpServer`), and answers the modes of built-in and external tools from a
  `PreToolUse` hook.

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
4. **The tools hook on the tools.** Inside the factory, the agent's tools go through
   `ratelTools(tools, adapter, { fakes })` (Python: `ratel_tools(tools, adapter, fakes=...)`),
   and every tool has a fake.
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
| `@ratel-ai/vercel-ai-sdk` | `aiSdkTools`, a mapping at `/tools`, replaces `sandboxTools()` at `/serve`, which goes away. It reads a record of AI SDK `Tool`s: the key is the name, `description`, the JSON schema of `inputSchema`; it wraps `execute`; an override sets `description`; a tool with no `execute` passes through undeclared. `aiSdk()` and the root entry do not change. |
| `@ratel-ai/mastra` | `mastraTools` at `/tools` replaces `sandboxTools()`, over a record of `createTool` tools: the key is the name, the JSON schema of `inputSchema`, it wraps `execute`, an override sets `description`. The root entry does not change. |
| `@ratel-ai/openai-agents` | `openAiAgentsTools` at `/tools` replaces `sandboxTools()` and its own copy of the fake logic. It wraps `invoke`, reads `name`, `description` and `parameters`, and sets `description` for an override. A refused call (`no_fake`, `no_fixture`) still answers the model with the error. Hosted tools pass through, undeclared. |
| `@ratel-ai/langgraph` | `langGraphTools` at `/tools` replaces `sandboxTools()` and its own copy of the fake logic. It wraps `_call`, reads `name`, `description` and the JSON schema of `schema`, and sets `description` for an override. The schema still checks the input first. |
| `@ratel-ai/eve` | No in-process mapping: the tools run in eve's server. `serveEve()` keeps the stubs, and gains the declaration (the tools eve reports go in `declaredTools`) and the refusal of a description override. `ratelSandbox()` and `ratel-eve` stay. |
| `ratel_ai` (Python) | `ratel_ai.tools.ratel_tools(tools, adapter, ...)` is new, with the function mapping as the default adapter, on top of `ratel_ai.serve.tool()`, which stays. Framework mappings (Pydantic AI first) follow as their own modules. |

The protocol gains two optional fields, both additive (ADR 0007): `description` in a tool setting
of the run request, and `declaredTools` in the run response. The CLI gains the `run` check of
`ratel doctor`, and `ratel init` writes the skill file and wires `ratelTools(tools, adapter)` in
place of `sandboxTools()`.

## Consequences

- A customer adds one call to their tools, the same in every framework, and Ratel gets
  the full definitions without tool discovery. The eval loop, the simulator and the Fixes work for
  an agent that only sends traces and runs in a sandbox.
- An eval run can try a Fix's description against the baseline in the same sandbox image, with
  no rebuild: the description travels in the run request.
- The adapters become mappings that one core applies, so a new framework is a mapping and its
  tests, and the modes behave the same everywhere. The shared core and its tests in both
  languages come first (RTL-892).
- The tool name the model sees is the only name. A customer who renamed tools between the model
  and their code loses that freedom; in return the name in the traces is the name in the eval.
- A per-run override reaches the model only when the agent is built inside the run. An agent
  built once at start-up runs the baseline description, and `ratel doctor` cannot tell; the lift
  recipe asks for the factory for that reason.
- Process-based runtimes meet the contract their own way, and some may not support every duty
  (eve and overrides). The eval runner says so instead of running a Fix arm unchanged.
- The `/tools` subpaths of the adapters must stay free of the native engine; the package-layout
  tests hold the line. Discovery stays a choice the agent makes by passing its own `ratel(config)`
  instance, and the catalog API is untouched.
- A coding agent can lift an agent with the person's consent by following one text, and prove it
  with `ratel doctor` without the app's secrets.
