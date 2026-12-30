import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AGENT_DIMENSION,
  GEN_AI,
  RATEL,
  RATEL_EXPERIMENT,
  RATEL_PROMPT,
} from "@/lib/ingest/otlp/constants";
import { isContentFreeAttributeKey } from "@/lib/ingest/otlp/content-keys";
import { ARGUMENT_KEYS, RESULT_KEYS } from "@/lib/ingest/otlp/derive-tools";
import { compileRql, type RqlContentAccess, type RqlPageFilter } from "../compile";

const NOW = new Date("2026-11-24T12:00:00Z");

const OWN = ["organization", "app.plan", "response_language"];

async function outcome(
  text: string,
  content: RqlContentAccess,
  filter?: RqlPageFilter,
  indexed: readonly string[] = OWN,
) {
  const compiled = await compileRql(text, {
    now: NOW,
    content,
    properties: { indexed },
    ...(filter ? { filter } : {}),
  });
  if (compiled.ok) return "ok";
  if (compiled.error.code === "no_content_access") {
    assert.match(compiled.error.fix, /content reading in project Settings/);
    assert.ok(compiled.error.message);
  }
  return compiled.error.code;
}

const read = (key: string) => `select attributes['${key}'] as v from events`;

/** Each key, and whether it reads with no content access. */
const KEYS: [string, boolean][] = [
  ["gen_ai.tool.name", true],
  ["gen_ai.request.model", true],
  ["gen_ai.prompt.name", true],
  ["ratel.prompt.version", true],
  ["error.type", true],
  ["mcp.server.name", true],
  ["service.version", true],
  ["deployment.environment.name", true],
  ["app.plan", true],
  ["gen_ai.tool.call.arguments", false],
  ["gen_ai.tool.call.arguments.city", false],
  ["gen_ai.tool.call.result", false],
  ["gen_ai.input.messages", false],
  ["gen_ai.input.messages.0.parts", false],
  ["gen_ai.prompt.0.role", false],
  ["gen_ai.prompt.template", false],
  ["ratel.search.query", false],
  ["ratel.experiment.query", false],
  ["ratel.wait.question", false],
  ["input.value", false],
  ["app.message", false],
  ["ai.response.toolCalls", false],
  ["ai.prompt.tools", false],
  ["gcp.vertex.agent.llm_request", false],
  ["gcp.vertex.agent.llm_response", false],
  ["tool_arguments.name", false],
  ["final_result", false],
  ["all_messages_events", false],
  ["gen_ai.input_messages", false],
  ["gen_ai.tool.parameters", false],
  ["gen_ai.choice", false],
  ["ratel.experiment.result_attrs", false],
  // A measure or a name of such a text is not the text.
  ["llm.usage.input_tokens", true],
  ["app.message_count", true],
  ["http.response.status_code", true],
  ["llm.token_count.prompt", true],
  ["llm.token_count.prompt_details.cache_read", true],
  ["ai.usage.promptTokens", true],
  ["ai.response.msToFirstChunk", true],
  ["gen_ai.response.time_to_first_chunk", true],
  ["gen_ai.response.service_tier", true],
  ["gen_ai.response.finish_reasons", true],
  ["llm.model_name", true],
  ["llm.system", true],
  ["ai.toolCall.name", true],
  ["openinference.span.kind", true],
  ["lk.function_tool.name", true],
  // The namespace of an instrumentation: refused unless the name is a measure or an identity.
  ["ai.value", false],
  ["ai.values", false],
  ["ai.response.providerMetadata", false],
  ["llm.function_call", false],
  ["llm.input_messages.0.message.name", false],
  ["llm.invocation_parameters", false],
  ["gcp.vertex.agent.data", false],
  ["logfire.msg", false],
  ["mlflow.spanInputs", false],
  ["mlflow.spanOutputs", false],
  ["lk.chat_ctx", false],
  ["lk.pii.user_input", false],
  ["lk.response.function_calls", false],
  ["pydantic_ai.all_messages", false],
  ["embedding.embeddings", false],
  ["retrieval.documents.0.document.id", false],
  ["mastra.model_step.input", false],
  ["otel.status_description", false],
  ["inputs", false],
  ["transcript", false],
  ["tool.parameters", false],
  ["user_prompt", false],
  ["new_context", false],
  ["system_reminders", false],
  ["system_prompt_preview", false],
  ["user_system_prompt", false],
  ["response.model_output", false],
  ["tool_input", false],
  ["full_command", false],
  ["bash_command", false],
  ["file_path", false],
  ["events", false],
  ["model_request_parameters", false],
  ["request_data", false],
  ["response_data", false],
  ["crew_inputs", false],
  ["flow_inputs", false],
  ["evaluation.explanation", false],
  ["system_prompt", false],
  ["braintrust.input_json", false],
  ["braintrust.output_json", false],
  ["braintrust.input.0.role", false],
  ["haystack.pipeline.input_data", false],
  ["haystack.component.output", false],
  ["gen_ai.prompt_json", false],
  ["crewai.task.description", false],
  ["traceloop.entity.input", false],
  ["langfuse.observation.input", false],
  ["user_prompt_length", true],
  ["langsmith.span.kind", true],
  ["langsmith.metadata.plan", true],
  ["braintrust.metadata.plan", true],
  // Found in the source of each writer that `KEYS_BY_WRITER` names.
  ["raw_input", false],
  ["request", false],
  ["data", false],
  ["exception.stacktrace", false],
  ["fastapi.arguments.values", false],
  ["smolagents.task", false],
  ["smolagents.additional_args", false],
  ["smolagents.managed_agents.0.managed_agent_prompt", false],
  ["smolagents.managed_agents.0.additional_prompting", false],
  ["evaluations.0.evaluation.explanation", false],
  ["annotations.0.annotation.explanation", false],
  ["annotation.explanation", false],
  ["trace.annotations.0.annotation.explanation", false],
  ["audio.transcript", false],
  ["message.contents.0.message_content.text", false],
  ["message.tool_calls.0.tool_call.function.name", false],
  ["tool.kwargs", false],
  ["agent.goal", false],
  ["agent.backstory", false],
  ["crew_agents", false],
  ["crew_tasks", false],
  ["task_description", false],
  ["task_expected_output", false],
  ["formatted_description", false],
  ["formatted_expected_output", false],
  ["db.chroma.query.where", false],
  ["db.milvus.search.filter", false],
  ["db.query.result.metadata", false],
  ["db.search.result.entity", false],
  ["pinecone.query.filter", false],
  ["pinecone.query.queries", false],
  ["langsmith.attachments", false],
  ["gen_ai.guardrail.match", false],
  ["gen_ai.content.completion.chunk", false],
  ["smolagents.max_steps", true],
  ["smolagents.tools_names", true],
  ["mastra.model_step.step_index", true],
  ["decision.token_count.input", true],
  ["gen_ai.client.operation.time_per_output_chunk", true],
  ["evaluations.0.evaluation.score", true],
  ["db.milvus.query.limit", true],
  ["db.query.result.score", true],
  ["langsmith.usage_metadata", true],
  ["langfuse.trace.tags", true],
  ["agent.name", true],
  ["crew_id", true],
  ["app.request", true],
  ["request.id", true],
  ["data.region", true],
  ["app.data", true],
  ["outputs", true],
  ["request_id", true],
  ["data_source", true],
  ["db.chroma.query.where_document", false],
  ["db.chroma.get.where_document", false],
  ["db.chroma.delete.where_document", false],
  ["agent.generate.argument.0", false],
  ["agent.stream.argument.0", false],
  ["message.function_call_arguments_json", false],
  ["embedding.text", false],
  ["embedding.vector", false],
  ["embedding.embeddings.0.embedding.text", false],
  ["retrieval.documents", false],
  ["reranker.input_documents.0.document.content", false],
  ["reranker.query", false],
  ["reranker.output_documents", false],
  ["retrieval.strategy", true],
  ["retrieval.hit_rate", true],
  ["embedding.cached", true],
  ["embedding.dimension", true],
  ["reranker.enabled", true],
  ["reranker.top_k", true],
  ["app.argument", true],
  // The project's own keys read, whatever words they have.
  ["ai.telemetry.metadata.plan", true],
  ["langfuse.trace.metadata.plan", true],
  ["app.user_question", true],
  ["response_language", true],
  ["document_category", true],
  ["message_channel", true],
];

for (const [key, reads] of KEYS)
  test(`attributes['${key}'] reads by the access of the run`, async () => {
    assert.equal(await outcome(read(key), "allowed"), "ok");
    assert.equal(await outcome(read(key), "withheld"), reads ? "ok" : "no_content_access");
  });

test("no key that ingest reads the payload of a tool call from reads without the access", async () => {
  for (const key of [...ARGUMENT_KEYS, ...RESULT_KEYS]) {
    assert.equal(await outcome(read(key), "withheld"), "no_content_access", key);
    // The same for an indexed property of that name, in the text and in the page filter.
    const property = `select properties['${key}'] as v from events`;
    assert.equal(await outcome(property, "withheld", {}, [key]), "no_content_access", key);
    const filter = { properties: { [key]: ["x"] } };
    assert.equal(
      await outcome("select count(*) from traces", "withheld", filter, [key]),
      "no_content_access",
      key,
    );
  }
});

test("each key of the conventions of Ratel that holds no captured text reads for every access", async () => {
  const keys = [GEN_AI, RATEL, RATEL_PROMPT, RATEL_EXPERIMENT, AGENT_DIMENSION]
    .flatMap((names) => Object.values(names))
    .filter((key) => !key.endsWith(".") && isContentFreeAttributeKey(key));
  assert.ok(keys.length > 40);
  for (const key of keys) assert.equal(await outcome(read(key), "withheld"), "ok", key);
});

test("the whole attributes object is read only with the access", async () => {
  for (const text of [
    "select attributes from events",
    "select * from events",
    "select count(*) from events where attributes is null",
    "select a['gen_ai.tool.name'] from (select attributes as a from events) as s",
  ])
    assert.equal(await outcome(text, "withheld"), "no_content_access", text);
  for (const text of ["select * from traces", "select trace_id, name, model from events"])
    assert.equal(await outcome(text, "withheld"), "ok", text);
});

test("trace properties and the page filter on them read for every access", async () => {
  for (const text of [
    "select properties['organization'] as org from traces",
    "select count(*) from traces where properties['organization'] = 'acme'",
    "select properties['app.plan'] as plan, count(*) from traces group by plan",
    "select properties['response_language'] as v from traces",
  ])
    assert.equal(await outcome(text, "withheld", {}, OWN), "ok", text);
  const own: RqlPageFilter[] = [
    { properties: { organization: ["acme"] } },
    { withoutProperties: ["organization"] },
    { properties: { response_language: ["it"] } },
    { and: [{ and: [{ properties: { "app.plan": ["pro"] } }] }] },
  ];
  for (const filter of own)
    assert.equal(await outcome("select count(*) from traces", "withheld", filter), "ok");
  for (const filter of [
    { withoutProperties: ["tool_response"] },
    { and: [{ and: [{ properties: { tool_response: ["x"] } }] }] },
  ])
    assert.equal(
      await outcome("select count(*) from traces", "withheld", filter),
      "no_content_access",
    );
});

test("a run that names no access reads no captured text", async () => {
  const compiled = await compileRql(read("gen_ai.tool.call.result"), { now: NOW } as never);
  assert.ok(!compiled.ok);
  assert.equal(compiled.error.code, "no_content_access");
});
