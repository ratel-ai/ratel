# entity-dimensions

Hand-written OTLP/JSON exports for `lib/otlp/dimensions/ingest.integration.test.ts`. One trace, sent by two processes:

- `agent.otlp.json`: service `support-app`. A `supervisor` agent invokes a `researcher` agent. The researcher makes one model call and one tool call (`docs__search`), which sends an MCP `tools/call` (a CLIENT span).
- `mcp-server.otlp.json`: service `docs-mcp`. The MCP server's `tools/call` SERVER span (its parent is the client span of the other export) and one inner span.

The two `tools/call` spans carry `mcp.session.id = sess-docs-1`.
- `mcp-client-call.otlp.json`: service `ratel-app`, a second trace. An MCP server's `tools/call` SERVER span with no parent in the export, as Ratel's own MCP server exports it: `gen_ai.agent.name = claude-code` names the MCP client that called, not an agent. One inner span.
