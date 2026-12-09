// A small Mastra agent that sends its traces to a Ratel install.
//
// Mastra's observability layer exports through `@mastra/otel-exporter`. The
// `custom` provider below points it at Ratel's OTLP endpoint with a project
// API key. Run it with `npm start` (see README.md).

import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { createTool } from "@mastra/core/tools";
import { Observability } from "@mastra/observability";
import { OtelExporter } from "@mastra/otel-exporter";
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

const getWeather = createTool({
  id: "get_weather",
  description: "Get today's weather for a city.",
  inputSchema: z.object({ city: z.string().describe("City name, e.g. Paris") }),
  execute: async ({ city }) => WEATHER[city.toLowerCase()] ?? { tempC: 18, rainChance: 0.3 },
});

const weatherAgent = new Agent({
  id: "weather-agent",
  name: "Weather agent",
  instructions: "You answer questions about the weather. Use the get_weather tool.",
  model: `anthropic/${process.env.RATEL_EXAMPLE_MODEL ?? "claude-haiku-5-5"}`,
  tools: { get_weather: getWeather },
});

const exporter = new OtelExporter({
  provider: {
    custom: {
      protocol: "http/protobuf",
      endpoints: { traces: `${baseUrl}/api/v1/traces` },
      headers: { Authorization: `Bearer ${apiKey}` },
    },
  },
  // Ratel reads the session and user from the standard keys too.
  metadataMapping: { sessionId: "session.id", userId: "user.id" },
});

const mastra = new Mastra({
  agents: { weatherAgent },
  storage: new InMemoryStore(),
  observability: new Observability({
    configs: {
      ratel: { serviceName: "ratel-example-mastra", exporters: [exporter] },
    },
  }),
});

const result = await mastra.getAgent("weatherAgent").generate(
  "What's the weather in Paris today? Should I bring an umbrella?",
  {
    tracingOptions: {
      metadata: { sessionId: "example-mastra", userId: "example-user" },
    },
  },
);

console.log(result.text);

// Flush the last spans before the process exits.
await mastra.shutdown();
console.log(`Sent the trace to ${baseUrl}. Open Traces in the console to see it.`);
