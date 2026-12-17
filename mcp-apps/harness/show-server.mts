/**
 * PROTOTYPE (show): a stdio MCP server for trying `show` in Claude without a database
 * (show-demo.ts). `--stage` adds the stages that let a pinned card change (stage_get).
 *
 *   cd mcp-apps && LOG_LEVEL=silent npx tsx harness/show-server.mts [--stage]
 *
 * With `--stage`, every message in and out is one line of RATEL_STAGE_LOG (stage-log.ts).
 * show-http.mts serves the same stage server over Streamable HTTP.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createShowDemoServer } from "./show-demo";
import { logStageTransport, openStageLog } from "./stage-log";

const stage = process.argv.includes("--stage");
const server = await createShowDemoServer({ stage });
const transport = new StdioServerTransport();
await server.connect(transport);
process.stderr.write(`ratel show demo server on stdio${stage ? ", with the stage" : ""}\n`);

if (stage) {
  const log = openStageLog();
  log(`start ${process.argv.slice(2).join(" ")} cwd ${process.cwd()}`);
  logStageTransport(transport, log);
}
