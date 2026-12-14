-- FCI-90: the MCP client that made a provided call (`claude-code`), as `otel_spans.mcp_client`
-- keeps it. A caller of the server, never an agent. Additive and safe to run again: ADD COLUMN IF
-- NOT EXISTS changes only the table's metadata, and the parts already stored read it as null.
ALTER TABLE spans {on_cluster} ADD COLUMN IF NOT EXISTS mcp_client Nullable(String) AFTER mcp_session_id;
