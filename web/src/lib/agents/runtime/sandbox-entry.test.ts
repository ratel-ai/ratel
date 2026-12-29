import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createAnthropic } from "@ai-sdk/anthropic";
import { tool } from "ai";
import { parse } from "yaml";
import { z } from "zod";
import { AGENT_MODEL_DEFAULTS } from "@/lib/agents/config";
import { selectEvals } from "@/lib/views/repositories/selection/select";
import { CASES } from "../../../../sandbox/project-agent/cases";
import {
  assertPriced,
  claudeModel,
  EFFORTS,
  MODELS,
  PRODUCTION,
  type RunParams,
  readParams,
} from "../../../../sandbox/project-agent/models";
import { caseOf, TOOL_MODES } from "../../../../sandbox/project-agent/run-case";

/**
 * The params, the cases and the configuration of the project agent's eval (`web/sandbox/project-agent`).
 * The image checks the cases themselves on its database (`start.sh check-harness`).
 */

const config = parse(
  readFileSync(join(import.meta.dirname, "../../../../sandbox/project-agent/ratel.yaml"), "utf8"),
) as {
  input: { example: unknown };
  params: Record<string, { options: string[]; default: string }>;
  tools: Record<string, { mode: string }>;
};

test("ratel.yaml declares the params, the tool modes and an example that the entry accepts", () => {
  assert.deepEqual(config.params.model?.options, [PRODUCTION, ...MODELS]);
  assert.equal(config.params.model?.default, PRODUCTION);
  assert.deepEqual(config.params.effort?.options, [...EFFORTS]);
  assert.deepEqual(
    Object.fromEntries(Object.entries(config.tools).map(([name, { mode }]) => [name, mode])),
    TOOL_MODES,
  );
  assert.ok(caseOf(config.input.example));
  const defaults = Object.fromEntries(
    Object.entries(config.params).map(([name, param]) => [name, param.default]),
  );
  assert.deepEqual(readParams({}), readParams(defaults));
});

test("the model `production` is the strong model of the code, by its real id", () => {
  const { strong } = AGENT_MODEL_DEFAULTS;
  assert.equal(readParams({ model: PRODUCTION }).model, strong);
  assert.equal(readParams({}).model, strong);
  assert.equal(readParams({ model: "claude-opus-5-6" }).model, "claude-opus-5-6");
  assert.doesNotThrow(() => assertPriced([strong]));
});

/**
 * Ratel's own change rule decides which evals a pull request runs. It maps a changed line that names
 * a tool to the evals of that tool, and no eval names the tools of this agent. So the prompt has a
 * path that the rule reads as the system prompt, and each line of it selects the eval.
 */
test("each line of a file that starts the eval workflow selects the eval", () => {
  const root = join(import.meta.dirname, "../../../../..");
  const workflow = parse(readFileSync(join(root, ".github/workflows/evals.yml"), "utf8")) as {
    on: { pull_request: { paths: string[] } };
  };
  const paths = workflow.on.pull_request.paths.filter((path) => path.startsWith("web/"));
  assert.ok(paths.length > 0);
  const evals = [{ id: "e", name: "project-agent", tools: [], rows: [{ id: "r", tools: [] }] }];
  const missed = paths.flatMap((path) =>
    readFileSync(join(root, path), "utf8")
      .split("\n")
      .filter((line) => {
        const file = { path, oldPath: path, status: "modified" as const, binary: false };
        const diff = [{ ...file, added: [`${line} x`], removed: [line] }];
        return (
          selectEvals({ diff, tools: Object.keys(TOOL_MODES), evals, traces: [] }).mode === "none"
        );
      })
      .map((line) => `${path}: ${line}`),
  );
  assert.deepEqual(missed, []);
});

test("a run with a model that has no price fails, and each model of the params has one", () => {
  assert.doesNotThrow(() => assertPriced(MODELS));
  assert.throws(() => assertPriced(["claude-unknown-9"]), {
    code: "no_price",
    message: /claude-unknown-9 has no price/,
  });
});

test("each case has its own id, and a row with an old text of a case fails", () => {
  assert.equal(new Set(CASES.map(({ id }) => id)).size, CASES.length);
  const [first] = CASES;
  assert.ok(first);
  assert.equal(caseOf({ case: first.id, message: first.message }), first);
  assert.throws(() => caseOf({ case: first.id, message: "An older text" }), { code: "stale_case" });
  assert.throws(() => caseOf({ message: first.message }), { code: "no_case" });
});

test("the effort goes to the calls with tools, and `default` sends none", async () => {
  for (const model of MODELS) {
    const low = await sentBodies({ model, effort: "low" });
    assert.deepEqual(low.withTools.output_config, { effort: "low" }, model);
    assert.equal(low.triage.output_config, undefined, model);
    const production = await sentBodies({ model, effort: "default" });
    assert.equal(production.withTools.output_config, undefined, model);
    assert.equal(production.withTools.model, model);
    // Claude 5.6 refuses a request with one of these fields.
    for (const field of ["thinking", "temperature", "top_p", "top_k"]) {
      assert.equal(field in low.withTools, false, `${model} ${field}`);
    }
  }
});

type Body = Record<string, unknown>;

/** The requests of one step with a tool and of one without, as the Anthropic API gets them. */
async function sentBodies(params: RunParams): Promise<{ withTools: Body; triage: Body }> {
  const bodies: Body[] = [];
  const anthropic = createAnthropic({
    apiKey: "test",
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({
        id: "msg",
        type: "message",
        role: "assistant",
        model: params.model,
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    },
  });
  const model = claudeModel("test", params, (_config, modelId) => anthropic(modelId));
  const input = {
    model: params.model,
    system: "system",
    messages: [{ role: "user" as const, content: "hello" }],
    maxOutputTokens: 100,
  };
  const read = tool({ description: "Reads.", inputSchema: z.object({}), execute: () => "ok" });
  await model.step({ ...input, tools: { read } });
  await model.step({ ...input, tools: {} });
  return { withTools: bodies[0] ?? {}, triage: bodies[1] ?? {} };
}
