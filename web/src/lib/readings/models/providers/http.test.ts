import assert from "node:assert/strict";
import { test } from "node:test";
import { bearer, ModelHttpError, poster, schemaInstruction, schemaShape } from "./http";

const SECRET = "sk-proj-leaked-1234";

function answering(status: number, body: string) {
  return poster("https://models.example/v1/chat", "OpenAI", bearer(undefined), {
    fetch: async () => new Response(body, { status }),
    sleep: async () => {},
  });
}

test("an error status keeps the server's words off the message (ADR-0018 §13), on `body` alone", async () => {
  const post = answering(401, `{"error":{"message":"Incorrect API key provided: ${SECRET}"}}`);
  const error = await post({}, { maxRetries: 0 }).then(
    () => assert.fail("expected a throw"),
    (thrown: unknown) => thrown,
  );
  assert.ok(error instanceof ModelHttpError);
  assert.equal(error.status, 401);
  assert.equal(error.message, "OpenAI answered 401");
  assert.ok(!error.message.includes(SECRET));
  assert.match(error.body ?? "", /Incorrect API key/);
});

test("the body kept on an error is cut to 500 characters", async () => {
  const post = answering(500, "x".repeat(2000));
  const error = await post({}, { maxRetries: 0 }).catch((thrown: unknown) => thrown);
  assert.ok(error instanceof ModelHttpError);
  assert.equal(error.body?.length, 500);
});

const JUDGE = {
  type: "object",
  properties: {
    pass: { type: "boolean", description: "true only when the run meets every criterion" },
  },
  required: ["pass"],
  additionalProperties: false,
};

test("the shape of an answer has a placeholder for each value, never the schema's own keys", () => {
  assert.deepEqual(schemaShape(JUDGE), { pass: "<true or false>" });
  assert.deepEqual(
    schemaShape({
      type: "object",
      properties: {
        name: { type: "string" },
        score: { type: "number" },
        tags: { type: "array", items: { type: "string" } },
        tier: { type: "string", enum: ["deep", "fast"] },
        owner: { type: ["object", "null"], properties: { id: { type: "integer" } } },
      },
    }),
    {
      name: "<text>",
      score: "<number>",
      tags: ["<text>"],
      tier: "<one of: deep, fast>",
      owner: { id: "<number>" },
    },
  );
});

test("a schema asked for in words shows the answer's shape first, and says the schema is not the answer", () => {
  const words = schemaInstruction(JUDGE);
  assert.match(words, /^Answer with one JSON object and nothing else/);
  assert.match(
    words,
    /in this shape, with your real values in place of each <\.\.\.>: \{"pass":"<true or false>"\}/,
  );
  assert.match(words, /the rules for the answer, not the answer\): \{"type":"object"/);
  assert.ok(words.indexOf('{"pass"') < words.indexOf('{"type"'));
});
