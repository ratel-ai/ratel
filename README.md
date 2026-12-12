<a href="https://www.ratel.sh">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/hero-light.svg">
    <img alt="Ratel, the continuous improvement layer for AI agents. From real runs to better agents." src="docs/assets/readme/hero-light.svg" width="100%">
  </picture>
</a>

<p align="center">
  <a href="#get-started"><img src="docs/assets/readme/btn-get-started.svg" height="40" alt="Get started"></a>
  <a href="https://www.ratel.sh/docs"><img src="docs/assets/readme/btn-docs.svg" height="40" alt="Docs"></a>
  <a href="https://discord.gg/75vAPdjYqT"><img src="docs/assets/readme/btn-discord.svg" height="40" alt="Discord"></a>
  <a href="https://x.com/ratelai"><img src="docs/assets/readme/btn-x.svg" height="40" alt="Follow on X"></a>
  <a href="https://www.linkedin.com/company/110589471/"><img src="docs/assets/readme/btn-linkedin.svg" height="40" alt="LinkedIn"></a>
</p>

<p align="center">
  <a href="https://github.com/ratel-ai/ratel/releases/latest"><img src="https://img.shields.io/github/v/release/ratel-ai/ratel?label=release&color=ed5126" alt="Latest release"></a>
  <a href="https://hub.docker.com/r/ratelai/ratel"><img src="https://img.shields.io/badge/docker-ratelai%2Fratel-023a2e?logo=docker&logoColor=white" alt="Docker image"></a>
  <a href="https://github.com/ratel-ai/ratel/actions/workflows/nightly.yml"><img src="https://github.com/ratel-ai/ratel/actions/workflows/nightly.yml/badge.svg?branch=main" alt="Nightly tests"></a>
  <a href="https://discord.gg/75vAPdjYqT"><img src="https://img.shields.io/discord/1478702964003705015?label=Discord&logo=discord&logoColor=white&color=5865F2" alt="Discord"></a>
  <a href="#license"><img src="https://img.shields.io/badge/license-MIT%20%26%20Apache--2.0-023a2e" alt="License"></a>
</p>

<br>

**Your agent fails in ways you never see.** A tool times out, a user asks the same thing twice, the agent apologizes and gives up. Ratel reads the traces your agent already sends, finds those moments, ranks them by what they cost you, and hands you the fix. Every new run feeds the next round.

<p align="center"><sub>Open source&nbsp;&nbsp;·&nbsp;&nbsp;Self-hosted&nbsp;&nbsp;·&nbsp;&nbsp;One Docker command&nbsp;&nbsp;·&nbsp;&nbsp;Any OpenTelemetry agent&nbsp;&nbsp;·&nbsp;&nbsp;Any model, or none</sub></p>

<br>

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/loop-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/loop-light.svg">
  <img alt="Traces from OpenTelemetry, the Vercel AI SDK, Mastra, LangGraph, the OpenAI Agents SDK, Pydantic AI, the Claude Agent SDK, Langfuse or LangSmith flow into Ratel. Ratel finds what goes wrong, drafts the fix, tests it on past runs and ships it after you approve. New runs from production feed the next round." src="docs/assets/readme/loop-light.svg" width="100%">
</picture>

Ratel sits beside your agent, not in its path. It reads the traces you already send, so it never slows a request down.

### 1. It finds what goes wrong

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/scene-find-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/scene-find-light.svg">
  <img alt="Nine runs of an agent stream in. A scan finds the failed tool calls, and they group into three issues, worst first: lookup_order times out, users have to ask twice, and a tool nobody calls. Agent health is 82 today, and 92 if these are fixed." src="docs/assets/readme/scene-find-light.svg" width="100%">
</picture>

**Agent health** scores your agent out of 100 and ranks what pulls the score down: tool calls that fail, users who have to ask twice, tools that nobody calls. Each issue shows what fixing it is worth, and the runs behind it.

### 2. It hands you the fix, tested on your own runs

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/scene-fix-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/scene-fix-light.svg">
  <img alt="The fix for lookup_order writes itself: a clearer tool description and a retry on timeout. The prompt is copied for Claude Code. Replayed on 48 past runs, the passing runs go from 34 to 46, and the pull request shows the result." src="docs/assets/readme/scene-fix-light.svg" width="100%">
</picture>

**Fixes** lists the changes that would help, each with a prompt for your coding agent. Before a fix ships, Ratel replays it on your past runs and checks its pull request, before and after *(experimental)*.

### 3. Your agent gets better every round

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/scene-improve-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/scene-improve-light.svg">
  <img alt="A chart of agent health over eight weeks climbs from 64 to 91, with a step up after each fix that shipped." src="docs/assets/readme/scene-improve-light.svg" width="100%">
</picture>

**Ship** records what went live and the fix each change came from. New runs come in, Ratel reads them again, and the next round starts.

<p align="center"><sub>These scenes are illustrations: the runs, the tools and the numbers are examples.</sub></p>

<details>
<summary><b>Peek at the console</b>: the sample project that every new install loads</summary>
<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/console-tour-dark.gif">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/console-tour-light.gif">
  <img alt="A tour of the Ratel console: Agent health with a score of 90, a trace step by step, the map of what people ask, the flow of what they ask next, and the list of fixes" src="docs/assets/readme/console-tour-light.gif" width="100%">
</picture>

Site Copilot loads by itself the first time the console opens, so you can explore before you send a single trace.

</details>

## Get started

```sh
curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/install.sh | sh
```

Then open **http://localhost:3000**. The installer works on macOS and Linux. It checks Docker, makes the secrets, starts Ratel and waits until it is healthy. Run it again to upgrade.

| Where | How |
|---|---|
| **A VM in your cloud** | `curl -fsSL https://raw.githubusercontent.com/ratel-ai/ratel/main/deploy.sh \| sh` finds your AWS, Google Cloud, Azure, DigitalOcean or Hetzner login and sets up a VM with TLS and a login. |
| **One click** | [![Launch Stack](https://s3.amazonaws.com/cloudformation-examples/cloudformation-launch-stack.png)](https://console.aws.amazon.com/cloudformation/home#/stacks/quickcreate?templateURL=https%3A%2F%2Fratel-public-templates.s3.amazonaws.com%2Fcloudformation%2Fratel.yaml&stackName=ratel) [![Deploy to Azure](https://aka.ms/deploytoazurebutton)](https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Fratel-ai%2Fratel%2Fmain%2Fdeploy%2Fazure%2Fazuredeploy.json) [![Open in Cloud Shell](https://gstatic.com/cloudssh/images/open-btn.svg)](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https%3A%2F%2Fgithub.com%2Fratel-ai%2Fratel&cloudshell_git_branch=main&cloudshell_tutorial=deploy%2Fcloudshell%2Ftutorial.md&show=terminal) |
| **By hand** | `git clone https://github.com/ratel-ai/ratel.git && cd ratel && docker compose up -d --wait` |
| **Only the image** | `ratelai/ratel` on Docker Hub, for linux/amd64 and linux/arm64, with any Postgres 16. |

Every option, the server setup, backups and upgrades are in **[Install and run Ratel](docs/self-hosting/install.md)**.

> [!IMPORTANT]
> The console has no login: anyone who reaches it is an admin. Ratel listens on `127.0.0.1` only. On a server, keep it behind a proxy with a login, or use the installer's `--access public`, which sets one up. See [On a server](docs/self-hosting/install.md#on-a-server).

### Send your first trace

Create a key in **Settings › API keys**. If your agent already runs OpenTelemetry, point it at Ratel. You need no Ratel package:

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
      One app and one Postgres, on your own machines. A model sees your traces only if you give Ratel its key.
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
- **[ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk)**: the TypeScript, Python and Rust SDKs
- **[llms.txt](llms.txt)**: the entry point for AI tools that read about Ratel

## Contributing

We'd love your help. Start with [CONTRIBUTING.md](CONTRIBUTING.md) (it also maps the repository), and [AGENTS.md](AGENTS.md) if a coding agent does the work. To report a vulnerability, see [SECURITY.md](SECURITY.md). Questions and ideas are welcome on [Discord](https://discord.gg/75vAPdjYqT).

<p align="center">
  <a href="https://star-history.com/#ratel-ai/ratel&Date">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ratel-ai/ratel&type=Date&theme=dark">
      <img alt="Star history of ratel-ai/ratel" src="https://api.star-history.com/svg?repos=ratel-ai/ratel&type=Date" width="560">
    </picture>
  </a>
</p>

## License

The `ratel-ai-core` engine, now in [ratel-ai/ratel-sdk](https://github.com/ratel-ai/ratel-sdk), is licensed under [Apache-2.0](LICENSE-APACHE), an explicit patent grant for the engine others embed. Everything else (the platform application, SDKs, telemetry helpers, examples) is [MIT](LICENSE.md). See [ADR-0006](docs/adr/0006-licensing.md) for the rationale.

<p align="center">
  <br>
  <a href="https://www.ratel.sh">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/mark-dark.svg">
      <img alt="Ratel" src="docs/assets/readme/mark-light.svg" width="56">
    </picture>
  </a>
</p>
