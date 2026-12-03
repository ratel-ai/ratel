import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bearer,
  ModelCallFinal,
  ModelHttpError,
  poster,
  schemaInstruction,
  schemaShape,
} from "./http";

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

/** A poster whose every attempt throws what `fail` gives; counts the attempts. */
function counting(fail: () => unknown, authorize = bearer(undefined)) {
  let attempts = 0;
  const post = poster("https://models.example/v1/chat", "OpenAI", authorize, {
    fetch: async () => {
      attempts++;
      throw fail();
    },
    sleep: async () => {},
  });
  return { post, attempts: () => attempts };
}

test("a refused redirect is not asked again: the next answer would redirect too", async () => {
  const redirected = new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
  const { post, attempts } = counting(() => redirected);
  const error = await post({}, { maxRetries: 2 }).catch((thrown: unknown) => thrown);
  assert.equal(attempts(), 1);
  assert.ok(error instanceof ModelCallFinal);
  assert.equal(error.message, "OpenAI answered with a redirect, which is not followed");
  assert.equal(error.cause, redirected);
});

test("a failed sign-in is not asked again, and is never sent", async () => {
  let fetched = 0;
  let signIns = 0;
  const login = new Error(`Could not load the default credentials ${SECRET}`);
  const post = poster(
    "https://models.example/v1/chat",
    "Google Cloud",
    () => {
      signIns++;
      throw login;
    },
    {
      fetch: async () => {
        fetched++;
        return new Response("{}");
      },
      sleep: async () => {},
    },
  );
  const error = await post({}, { maxRetries: 2 }).catch((thrown: unknown) => thrown);
  assert.equal(signIns, 1);
  assert.equal(fetched, 0);
  assert.ok(error instanceof ModelCallFinal);
  assert.equal(error.message, "Google Cloud: the sign-in failed");
  assert.equal(error.cause, login);
});

test("the network and the time limit are still asked again", async () => {
  for (const fail of [
    () =>
      new TypeError("fetch failed", {
        cause: Object.assign(new Error("x"), { code: "ECONNRESET" }),
      }),
    () => new DOMException("The operation was aborted due to timeout", "TimeoutError"),
  ]) {
    const { post, attempts } = counting(fail);
    await post({}, { maxRetries: 2 }).catch(() => {});
    assert.equal(attempts(), 3);
  }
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
