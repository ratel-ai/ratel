<a href="https://www.ratel.sh?utm_source=github&utm_campaign=repo&utm_content=readme">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/hero-light.svg">
  <img alt="Ratel, the continuous improvement platform for AI agents. From real runs to better agents: see what your agent gets wrong in production, and the exact change that fixes it, found in the traces you already send." src="docs/assets/readme/hero-light.svg" width="100%">
</picture>
</a>

<p align="center">
  <a href="#get-started"><img src="docs/assets/readme/btn-get-started.svg" height="40" alt="Get started" align="absmiddle"></a>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="https://www.ratel.sh/docs?utm_source=github&utm_campaign=repo&utm_content=readme_docs"><img src="docs/assets/readme/logo-docs.svg" height="16" alt="" align="absmiddle"> Docs</a>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="https://app.slack.com/t/ratelclub/join/Wn5w68JcbVc"><img src="docs/assets/readme/logo-slack.svg" height="16" alt="" align="absmiddle"> Slack</a>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="https://x.com/ratelai"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/logo-x-dark.svg"><img src="docs/assets/readme/logo-x-light.svg" height="15" alt="" align="absmiddle"></picture> Follow on X</a>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="https://www.linkedin.com/company/110589471/"><img src="docs/assets/readme/logo-linkedin.svg" height="16" alt="" align="absmiddle"> LinkedIn</a>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <a href="https://www.youtube.com/@ratel_sh"><img src="docs/assets/readme/logo-youtube.svg" height="16" alt="" align="absmiddle"> YouTube</a>
</p>

<p align="center">
  <a href="https://github.com/ratel-ai/ratel/releases/latest"><img src="https://img.shields.io/github/v/release/ratel-ai/ratel?label=release&color=ed5126" alt="Latest release"></a>
  <a href="https://hub.docker.com/r/ratelai/ratel"><img src="https://img.shields.io/badge/docker-ratelai%2Fratel-023a2e?logo=docker&logoColor=white" alt="Docker image"></a>
  <a href="https://github.com/ratel-ai/ratel/actions/workflows/nightly.yml"><img src="https://github.com/ratel-ai/ratel/actions/workflows/nightly.yml/badge.svg?branch=main" alt="Nightly tests"></a>
  <a href="https://app.slack.com/t/ratelclub/join/Wn5w68JcbVc"><img src="https://img.shields.io/badge/Slack-join-4A154B?logo=slack&logoColor=white" alt="Slack"></a>
  <a href="#license"><img src="https://img.shields.io/badge/license-Apache--2.0-023a2e" alt="License"></a>
</p>

<p align="center"><sub>Open source&nbsp;&nbsp;·&nbsp;&nbsp;Self-hosted&nbsp;&nbsp;·&nbsp;&nbsp;One Docker command&nbsp;&nbsp;·&nbsp;&nbsp;Any OpenTelemetry agent&nbsp;&nbsp;·&nbsp;&nbsp;Any model, or none</sub></p>

<br>

**Observability that ends in a fix.** Traces tell you what your agent did. Ratel reads them for you: what goes wrong, what people actually ask for, and the exact change that would make your agent find and finish more. Then it checks that the change worked.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/loop-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/loop-light.svg">
  <img alt="Traces from OpenTelemetry, the Vercel AI SDK, Mastra, LangGraph, the OpenAI Agents SDK, Pydantic AI, the Claude Agent SDK, Langfuse or LangSmith flow into Ratel. Ratel finds what goes wrong, drafts the fix, tests it on past runs and ships it after you approve. New runs from production feed the next round." src="docs/assets/readme/loop-light.svg" width="100%">
</picture>

Ratel sits beside your agent, not in its path. It reads the traces you already send, so it never slows a request down.

## What you see in your traces

### Agent health: one score, and what pulls it down

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/health-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/health-light.svg">
  <img alt="Agent health: a score of 82 out of 100 over the last 30 days. The readings behind it: runs end well 91%, no self-corrections 86%, calls work 93%. The issues, most points first: retries after errors, gives up after a failure, slow tool calls, a tool nobody calls." src="docs/assets/readme/health-light.svg" width="100%">
</picture>

Every turn is read for failing calls, retries, detours, apologies and give-ups. Each issue says what fixing it is worth, and links to the runs behind it.

### Intents: what people actually ask your agent

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/intents-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/intents-light.svg">
  <img alt="Asks such as where is my order, I want a refund and can I get a copy of my invoice group into intents: order status, refunds, address change, cancellations and invoices, each with the tools it uses and what people ask next. Invoices go mostly unanswered, because no tool answers them." src="docs/assets/readme/intents-light.svg" width="100%">
</picture>

Asks group into intents, with the tools each one uses, how often it gets answered, and what people ask next. An intent that no tool answers becomes a fix.

### Fixes: the change that makes your agent better

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/fixes-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/fixes-light.svg">
  <img alt="A run's spans: the same get_order call fails three times with a timeout. Ratel drafts the fix, make a tool fail clearly, with its evidence (41 runs) and its worth (+4 points), and a prompt to copy into a coding agent. Below it, the fixes it finds light up one by one: make a tool fail clearly, tell two tools apart, retire a tool, combine steps, run in parallel and build a tool." src="docs/assets/readme/fixes-light.svg" width="100%">
</picture>

Each fix comes from a pattern in your spans, with its evidence, what it's worth, and a prompt to paste into your coding agent. Before it ships, Ratel can replay it on your past runs *(experimental)*.

Some of the fixes Ratel finds, and the pattern behind each:

| Fix | Found when |
|---|---|
| **Combine steps** | The agent calls the same tools in the same order, every time, for an ask. |
| **Build a tool** | An ask takes a different detour every time, because no tool answers it. |
| **Make a tool fail clearly** | The same call is retried with the same error. |
| **Tell two tools apart** | Two tools are picked for the same ask. |
| **Retire a tool** | Nobody called the tool in weeks, yet every prompt carries it. |
| **Run in parallel** | Two independent calls run one after the other. |

<p align="center"><sub>The animations are illustrations: the runs, tools and numbers are examples. The fixes, readings and views are the product's own.</sub></p>

## The console

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/console-tour-dark.gif">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/console-tour-light.gif">
  <img alt="A tour of the Ratel console: Agent health with a score of 90, a trace step by step, the map of what people ask, the flow of what they ask next, and the list of fixes" src="docs/assets/readme/console-tour-light.gif" width="100%">
</picture>

<p align="center"><sub>Agent health, a trace step by step, the intents map, what people ask next, and the fixes: on Site Copilot, the sample project that `docker compose --profile demo run --rm demo` loads.</sub></p>

## Get started

```sh
curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/install.sh | sh
```

Then open **http://localhost:3000** and sign in with the admin email and password that the installer prints at the end. The installer works on macOS and Linux. It checks Docker, makes the secrets, starts Ratel and waits until it is healthy. Run it again to upgrade.

| Where | How |
|---|---|
| **A VM in your cloud** | `curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/deploy.sh \| sh` finds your AWS, Google Cloud, Azure, DigitalOcean or Hetzner login and sets up a VM with TLS and a login. |
| **One click** | <img src="docs/assets/readme/logo-aws.svg" height="16" alt="" align="absmiddle"> [Deploy on AWS](https://console.aws.amazon.com/cloudformation/home#/stacks/quickcreate?templateURL=https%3A%2F%2Fratel-public-templates.s3.amazonaws.com%2Fcloudformation%2Fratel.yaml&stackName=ratel)&nbsp;&nbsp;&nbsp;&nbsp;<img src="docs/assets/readme/logo-azure.svg" height="16" alt="" align="absmiddle"> [Deploy on Azure](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Fratel-ai%2Fratel%2Fmain%2Fdeploy%2Fazure%2Fazuredeploy.json)&nbsp;&nbsp;&nbsp;&nbsp;<img src="docs/assets/readme/logo-gcp.svg" height="16" alt="" align="absmiddle"> [Deploy on Google Cloud](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https%3A%2F%2Fgithub.com%2Fratel-ai%2Fratel&cloudshell_git_branch=main&cloudshell_tutorial=deploy%2Fcloudshell%2Ftutorial.md&show=terminal) |
| **By hand** | `git clone https://github.com/ratel-ai/ratel.git && cd ratel && docker compose up -d --wait` |
| **Only the image** | `ratelai/ratel` on Docker Hub, for linux/amd64 and linux/arm64, with any Postgres 16 and ClickHouse 25.8 (`CLICKHOUSE_URL` is required). |

Every option, the server setup, backups and upgrades are in **[Install and run Ratel](docs/self-hosting/install.md)**.

> [!IMPORTANT]
> Ratel listens on `127.0.0.1` only, and the console has its own login. On a server, put a proxy with TLS in front of it, or use the installer's `--access public`, which sets one up. See [On a server](docs/self-hosting/install.md#on-a-server) and [Sign in](docs/self-hosting/install.md#sign-in).

### Send your first trace

The console's onboarding creates your first project and its key (later keys are in **Settings › API keys**). If your agent already runs OpenTelemetry, point it at Ratel. You need no Ratel package:

```sh
export RATEL_API_KEY=rtl_...
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:3000
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20$RATEL_API_KEY"
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
```

<details>
<summary><b>TypeScript</b>: add Ratel next to the exporters you already have</summary>

```sh
npm install @ratel-ai/sdk @opentelemetry/api @opentelemetry/sdk-node @opentelemetry/sdk-trace-base @opentelemetry/exporter-trace-otlp-proto
```

```ts
import { NodeSDK } from "@opentelemetry/sdk-node";
import { RatelSpanProcessor } from "@ratel-ai/sdk/otel";

const sdk = new NodeSDK({
  serviceName: "my-agent",
  spanProcessors: [
    // Reads RATEL_API_KEY. Sends only the gen_ai.* and ratel.* spans to Ratel.
    new RatelSpanProcessor({ endpoint: "http://localhost:3000/v1/traces" }),
  ],
});

sdk.start();
```

</details>

<details>
<summary><b>Python, curl, and the OpenTelemetry Collector</b></summary>

The console's **Settings › API keys** has a snippet for each, filled in with your address. [Sending data](docs/self-hosting/sending-data.md) covers every endpoint, the Collector for gRPC and for sending to two backends at once, loading past traces from a file, and which attributes fill which pages.

</details>

Ratel reads the OpenTelemetry GenAI conventions, OpenInference, OpenLLMetry, Logfire, and the keys of Langfuse and LangSmith. Each of these examples is a small agent that you can run in a minute:

<p align="center">
  <a href="examples/vercel-ai-sdk"><img src="https://img.shields.io/badge/Vercel_AI_SDK-151b23?style=for-the-badge&logo=vercel&logoColor=white" alt="Vercel AI SDK"></a>
  <a href="examples/mastra"><img src="https://img.shields.io/badge/Mastra-151b23?style=for-the-badge" alt="Mastra"></a>
  <a href="examples/claude-agent-sdk"><img src="https://img.shields.io/badge/Claude_Agent_SDK-151b23?style=for-the-badge&logo=claude&logoColor=white" alt="Claude Agent SDK"></a>
  <a href="examples/openai-agents"><img src="https://img.shields.io/badge/OpenAI_Agents_SDK-151b23?style=for-the-badge" alt="OpenAI Agents SDK"></a>
  <a href="examples/langgraph"><img src="https://img.shields.io/badge/LangGraph-151b23?style=for-the-badge&logo=langchain&logoColor=white" alt="LangGraph"></a>
  <a href="examples/pydantic-ai"><img src="https://img.shields.io/badge/Pydantic_AI-151b23?style=for-the-badge&logo=pydantic&logoColor=white" alt="Pydantic AI"></a>
  <a href="examples/plain-otel-genai"><img src="https://img.shields.io/badge/Plain_OpenTelemetry-151b23?style=for-the-badge&logo=opentelemetry&logoColor=white" alt="Plain OpenTelemetry"></a>
</p>

## Ask your coding agent

Ratel is also an MCP server. Connect Claude Code, Cursor, VS Code or Claude Desktop, and ask about your agent where you write its code:

```sh
claude mcp add --transport http ratel http://localhost:3000/api/mcp \
  --header "Authorization: Bearer $RATEL_API_KEY"
```

> *"What did my agent get wrong this week?"*&nbsp;&nbsp;·&nbsp;&nbsp;*"Which tool fails most, and why?"*&nbsp;&nbsp;·&nbsp;&nbsp;*"Make the top fix."*

The console's **Integrations** page has the setup for each client. [How the MCP server works](web/src/lib/mcp/README.md).

## Why Ratel

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>Your data stays home</h3>
      One app with its Postgres and ClickHouse, on your own machines. The install sends nothing to Ratel, and a model sees your traces only if you give Ratel its key.
    </td>
    <td width="33%" valign="top">
      <h3>Any model, or none</h3>
      Claude, OpenAI, Google, Bedrock, a gateway or your own Ollama. With no key, Ratel makes no model call at all.
    </td>
    <td width="33%" valign="top">
      <h3>Standards in, standards out</h3>
      OpenTelemetry in, MCP out. Keep your framework, your exporters and your other tools.
    </td>
  </tr>
</table>

## Learn more

- **[Install and run Ratel](docs/self-hosting/install.md)**: every install path, models, the server setup, backups and upgrades
- **[The console](docs/console.md)**: every page, the experimental features, the proactive agent, GitHub and Slack
- **[Sending data](docs/self-hosting/sending-data.md)**: endpoints, limits, the Collector and the attributes Ratel reads
- **[All guides](docs/README.md)** and the **[architecture decisions](docs/adr/README.md)**
- **[ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk)**: the TypeScript, Python and Rust SDKs (MIT)
- **[llms.txt](llms.txt)**: the entry point for AI tools that read about Ratel

## Contributing

We'd love your help. Start with [CONTRIBUTING.md](CONTRIBUTING.md) (it also maps the repository), and [AGENTS.md](AGENTS.md) if a coding agent does the work. To report a vulnerability, see [SECURITY.md](SECURITY.md). Questions and ideas are welcome on [Slack](https://app.slack.com/t/ratelclub/join/Wn5w68JcbVc).

<p align="center">
  <a href="https://star-history.com/#ratel-ai/ratel&Date">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ratel-ai/ratel&type=Date&theme=dark">
      <img alt="Star history of ratel-ai/ratel" src="https://api.star-history.com/svg?repos=ratel-ai/ratel&type=Date" width="560">
    </picture>
  </a>
</p>

## License

Ratel is licensed under the [Apache License 2.0](LICENSE): the platform application, its packages and the examples. The SDKs in [ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk), including the `ratel-ai-core` engine, are licensed under the MIT License. See [ADR-0006](docs/adr/0006-licensing.md) for the rationale.

<p align="center">
  <br>
  <a href="https://www.ratel.sh?utm_source=github&utm_campaign=repo&utm_content=readme">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/mark-dark.svg">
      <img alt="Ratel" src="docs/assets/readme/mark-light.svg" width="56">
    </picture>
  </a>
</p>
