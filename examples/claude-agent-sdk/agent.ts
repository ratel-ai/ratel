// A small Claude Agent SDK agent that sends its telemetry to a Ratel install.
//
// The Agent SDK runs Claude Code in a child process, and Claude Code exports
// OpenTelemetry itself when the environment turns it on. The env below points
// its traces at Ratel with a project API key. Run it with `npm start`
// (see README.md).

import { randomUUID } from "node:crypto";
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

const baseUrl = (process.env.RATEL_BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const apiKey = process.env.RATEL_API_KEY;
if (!apiKey) {
  throw new Error("Set RATEL_API_KEY to a project API key (Settings > API keys in the console).");
}
if (!process.env.ANTHROPIC_API_KEY) {
  throw new Error("Set ANTHROPIC_API_KEY: the agent calls a Claude model.");
}

const WEATHER: Record<string, { tempC: number; rainChance: number }> = {
  paris: { tempC: 14, rainChance: 0.7 },
  lisbon: { tempC: 22, rainChance: 0.1 },
};

const weather = createSdkMcpServer({
  name: "weather",
  tools: [
    tool(
      "get_weather",
      "Get today's weather for a city.",
      { city: z.string().describe("City name, e.g. Paris") },
      async ({ city }) => {
        const report = WEATHER[city.toLowerCase()] ?? { tempC: 18, rainChance: 0.3 };
        return { content: [{ type: "text", text: JSON.stringify(report) }] };
      },
    ),
  ],
});

// Claude Code's own OpenTelemetry switches. Its traces (beta) carry the GenAI
// attributes Ratel reads. Its log events are named `claude_code.*`, which
// Ratel does not keep, so logs and metrics stay off. Ratel serves the
// standard OTLP path /v1/traces, so the base URL is the whole endpoint.
const telemetryEnv = {
  CLAUDE_CODE_ENABLE_TELEMETRY: "1",
  CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: "1",
  OTEL_TRACES_EXPORTER: "otlp",
  OTEL_LOGS_EXPORTER: "none",
  OTEL_METRICS_EXPORTER: "none",
  OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
  OTEL_EXPORTER_OTLP_ENDPOINT: baseUrl,
  OTEL_EXPORTER_OTLP_HEADERS: `Authorization=Bearer ${apiKey}`,
  OTEL_SERVICE_NAME: "ratel-example-claude-agent-sdk",
  // Tool names and arguments on the tool spans.
  OTEL_LOG_TOOL_DETAILS: "1",
};

// Claude Code puts the session id on every span; Ratel groups traces by it.
const sessionId = randomUUID();

for await (const message of query({
  prompt: "What's the weather in Paris today? Should I bring an umbrella?",
  options: {
    model: process.env.RATEL_EXAMPLE_MODEL ?? "claude-haiku-5-5",
    systemPrompt: "You answer questions about the weather. Use the get_weather tool.",
    sessionId,
    // Only the weather tool; no built-in tools and no settings from disk.
    tools: [],
    settingSources: [],
    mcpServers: { weather },
    allowedTools: ["mcp__weather__get_weather"],
    maxTurns: 5,
    env: { ...process.env, ...telemetryEnv },
  },
})) {
  if (message.type === "result") {
    console.log(message.subtype === "success" ? message.result : `Run ended: ${message.subtype}`);
  }
}

console.log(`Sent session ${sessionId} to ${baseUrl}. Open Traces in the console to see it.`);
