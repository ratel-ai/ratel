/**
 * PROTOTYPE (show): a stdio MCP server for trying `show` in Claude without a database
 * (show-demo.ts). `--stage` adds the side panel's stages (stage_set, stage_get).
 *
 *   cd mcp-apps && LOG_LEVEL=silent npx tsx harness/show-server.mts [--stage]
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createShowDemoServer } from "./show-demo";

const stage = process.argv.includes("--stage");
const server = await createShowDemoServer({ stage });
await server.connect(new StdioServerTransport());
process.stderr.write(`ratel show demo server on stdio${stage ? ", with the stage" : ""}\n`);
