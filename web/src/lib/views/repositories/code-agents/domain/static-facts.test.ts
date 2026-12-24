import assert from "node:assert/strict";
import { test } from "node:test";
import { TYPESCRIPT_REPO } from "../fixtures";
import { staticFacts, withFallback } from "./static-facts";

const files = (record: Record<string, string>) =>
  Object.entries(record).map(([path, content]) => ({ path, content }));

test("reads the model, the system prompt and the tools of a generateText call", () => {
  const facts = staticFacts(
    files({
      "src/agent.ts": TYPESCRIPT_REPO["src/agent.ts"],
      "src/prompt.ts": TYPESCRIPT_REPO["src/prompt.ts"],
    }),
  );
  assert.deepEqual(facts, {
    name: null,
    model: "claude-sonnet-5-5",
    prompts: [{ name: "SYSTEM", text: "You are a careful research assistant." }],
    tools: [
      { name: "searchPapers", description: "Search papers by topic.", schema: null, kind: "tool" },
    ],
  });
});

test("reads a model id held by a constant, and a literal system prompt", () => {
  const facts = staticFacts(
    files({
      "lib/models.ts": 'export const NAMER_MODEL = "claude-haiku-5-5";\n',
      "lib/job.ts": `const { object } = await generateObject({
  model: client(NAMER_MODEL),
  system: "Name each cluster in three words.",
  schema,
});
`,
    }),
  );
  assert.equal(facts.model, "claude-haiku-5-5");
  assert.deepEqual(facts.prompts, [{ name: "system", text: "Name each cluster in three words." }]);
  assert.deepEqual(facts.tools, []);
});

test("the model's facts win; the static ones fill only what it left empty", () => {
  const model = { name: "Research", model: null, prompts: [], tools: [] };
  const fallback = {
    name: null,
    model: "gpt-5.1",
    prompts: [{ name: "system", text: "Be brief." }],
    tools: [],
  };
  assert.deepEqual(withFallback(model, fallback), {
    name: "Research",
    model: "gpt-5.1",
    prompts: [{ name: "system", text: "Be brief." }],
    tools: [],
  });
});
