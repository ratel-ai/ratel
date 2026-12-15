# `lib/readings/topics` (L4)

What people ask the agent about. The `assign_topics` job reads a project's last 30 days of
closed turns, takes each turn's ask (the user's message, else the model prompt, else the
agent's first search), groups the distinct asks into topics and writes every turn's place:
`trace_topics` (names and one-line descriptions), `trace_turn_topics` (one row per turn:
topic, retry, none or no ask, with sentiment where the user's own words were read) and
`trace_topic_insights` (the numbers and the flows across a conversation's turns). The job is
queued by each signal run through `computeSeams.enqueueTopics`, which `register.ts` fills.

| File | Holds |
|---|---|
| `asks.ts` | each turn's ask and its source; distinct asks; retries (a turn asking the previous turn's question again) |
| `group.ts`, `place.ts` | grouping by wording (the symmetric-BM25 clusterer) and placement: the judge where configured, else where the ask went before, else the topic whose asks share the most words |
| `evolve.ts`, `name.ts` | new topics from what fits none, retirement, and names: one model call per run, or from the asks' own words |
| `sentiment.ts` | positive, neutral or negative, from the user's own words: the judge, else a small lexicon |
| `patterns.ts`, `flows.ts`, `stats.ts` | each topic's tool pattern (the signal run's helper tools set aside), the flows, the per-topic numbers |
| `job.ts`, `queries.ts`, `schema.ts`, `register.ts` | the reading, its reads and writes, the three tables, the registration |

**By source.** Topics are clustered over the whole project, so one name means one thing in every
agent and MCP server. Each placed turn knows its source through its `trace_turns` row
(`agent_key`, `mcp_server`), so the job also tells the reading over each source's own turns
(`sources.ts`, at most 20 sources) and stores it in `TopicInsights.bySource`. `list_intents` and
`get_intent` with `agentKey` or `mcpServer` read those numbers. With no source, nothing changes.

**Model use.** Placement and sentiment ask the judge through `readings/decisions`
(`OPENAI_API_KEY`; `TOPICS_MAX_JUDGE_TOKENS` caps a reading); names need
a text model from the model kit (`readings/models`, ADR-0018): Claude with `ANTHROPIC_API_KEY`
(`TOPICS_LABEL_MODEL`, else `TRACE_WORKFLOW_LABEL_MODEL`, else `readings/model-defaults.ts`), or
the provider `MODEL_PROVIDER` names (its model for the feature). With no key every ask is placed by wording, sentiment comes from
the lexicon and topics are named from their own asks (`label_source = 'words'`); nothing leaves
the process (`readings/no-outbound-without-key.test.ts`).

In `job.ts` OpenAI is the one decision engine; the judge comes from `readings/decisions`. The
Intents page read models (`view`, `explain`,
`map-model`, `flow-layout`, `examples`, `steps`, `steps-load`) are `lib/views/intents/topics-*`.

`loadModelOnlyTraces` reads the model calls from ClickHouse when the telemetry reads go there (ADR-0025): the window's calls grouped by trace, then the traces with a tool step, in a second read.
