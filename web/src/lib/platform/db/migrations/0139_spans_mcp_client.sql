-- FCI-90: the MCP client of a provided call (`claude-code`), kept apart from agent_key.
ALTER TABLE "otel_spans" ADD COLUMN "mcp_client" text;
