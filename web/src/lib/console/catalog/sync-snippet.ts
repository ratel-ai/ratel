import { apiUrl } from "@/lib/platform/app-config";

/**
 * The SDK snippet that registers a tool and attaches the platform, shown
 * wherever the console teaches tool sync. A plain module, so a client view can
 * use it without pulling in the component that renders it. The SDK has no
 * default address, so the attach call names this deployment's API root, and
 * the runtime's catalog and events land here.
 */
export const TOOL_CATALOG_SNIPPET = `import { ratel } from "@ratel-ai/sdk";
import { attach } from "@ratel-ai/sdk/platform";

const runtime = ratel();
attach(runtime, { baseUrl: "${apiUrl()}", usePlatformDefinitions: true }); // Reads RATEL_API_KEY.

await runtime.tools.register({
  id: "weather.lookup",
  name: "weather.lookup",
  description: "Fetch a forecast for one city.",
  inputSchema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
  outputSchema: { type: "object" },
  execute: async ({ city }) => getForecast(city),
});`;
