# `lib/catalog` (L2)

The catalog contract: the skills a project publishes and the tool definitions the SDKs pull.

| Path | Holds |
|---|---|
| `schema.ts` | `skills`, `tool_definitions` |
| `queries.ts` | published catalog reads, skill CRUD, catalog ETag updates |
| `wire.ts`, `wire-v2.ts` | protocol/v1 and v2 sync shapes and ETags |
| `manage.ts` | Zod inputs for create/edit/status |
| `import.ts` | bulk upsert-by-name for onboarding |
| `pull-route-handler.ts`, `pull-route-handler-v2.ts` | Bearer pull for `GET /v1/catalog` and `/v2/catalog` |
| `serialize.ts`, `resolve-project.ts`, `http.ts` | management API serialization, and session project and skill resolve by membership |
| `agent-tools/` | the full skill shape the console and the agent tools share |
| `skills/` | markdown and model-json helpers for skill bodies |
| `agent-config/` | prompts and models (ADR-0019), on for every project: `schema` (`prompts`, `model_configs`), `domain` (the lifecycle, the Zod inputs, the `{{name}}` variables), `queries` (each write keeps its version in `prompt_versions`, ADR-0030; a candidate has no version until `publishPromptVersion` publishes it, and a restore publishes an older one), `actions` (what the console's session routes and the MCP operations share; `promptVersionActions` lists and publishes versions), `serialize`, `wire` (the `GET /v1/agent-config` body and its ETag over the published revisions), `pull-route-handler` and `__fixtures__/agent-config-vectors.json`, the vectors the SDKs share |

Routes: `GET /api/v1/catalog`, `GET /api/v2/catalog`, `GET /api/v1/agent-config`, `PUT /api/v1/catalog/snapshot`,
`/api/v1/skills/**`, the console's `/api/skills-catalog/**`, and the console's
`/api/projects/[projectId]/prompts/**` and `/models/**` (handlers in `lib/views/agent-config`).
