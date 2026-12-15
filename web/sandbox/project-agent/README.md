# `web/sandbox/project-agent`: the Project Agent on Ratel's sandbox evals

The eval entry of the Project Agent (`project_agent`, the `agent_run` job of a project agent
thread). Ratel runs this image on a dataset and scores each answer against a pinned baseline.

`eval.ts` serves `createProjectAgent(deps)` (`src/lib/agents/runtime/agent.ts`) with
`serve` of `@ratel-ai/vercel-ai-sdk`. Each run posts its input in a new thread of an in-memory
store and runs one turn, as the job does in the app. The tools are those of a member's chat run
(`job.ts`), wrapped with `withRatel`. Their stores are absent: every tool and the memory recall
(`recall_memory_context`, a context function) are simulated, and the fakes in `eval.ts` answer
them. Fakes live only in `eval.ts`.

Input: `{ "message": "..." }`, `{ "messages": [...] }` or a string. Param `model`: the strong
model. Secret: `ANTHROPIC_API_KEY`, set on Ratel in the Secrets of the sandbox. Without it the
agent answers that it has no model, as the app does.

## Build, check, push

From `web/`:

```bash
pnpm sandbox:project-agent:build          # bundles eval.ts into dist/eval.mjs
cd sandbox/project-agent
npx @ratel-ai/cli doctor --platform linux/amd64
RATEL_API_KEY=... npx @ratel-ai/cli push  # a project key of Ratel
```

## Layout

```
ratel.yaml   the configuration of the agent on Ratel: input example, param, secret, tool modes
Dockerfile   node:24-slim, @ratel-ai/sdk (native addon) and dist/eval.mjs
eval.ts      the eval entry and its fakes
```
