import assert from "node:assert/strict";
import { test } from "node:test";
import { bedrockCall, bedrockRatesOf } from "./bedrock-prices";
import { costFor, MODEL_PRICES, type PriceBook, priceFor, resolvePrice } from "./pricing";

const SONNET = "claude-sonnet-5-5";
const HAIKU = "claude-haiku-4-5";
const ARN = "arn:aws:bedrock:eu-central-1:123456789012";
const GOV_ARN = "arn:aws-us-gov:bedrock:us-gov-west-1";
const SONNET_GLOBAL = { input: 2, output: 10, cachedInput: 0.1, cacheWrite: 2.5 };
const SONNET_REGIONAL = { input: 2.2, output: 11, cachedInput: 0.11, cacheWrite: 2.75 };
const SONNET_GOVCLOUD = { input: 2.4, output: 12, cachedInput: 0.12, cacheWrite: 3 };
const HAIKU_REGIONAL = { input: 1.1, output: 5.5, cachedInput: 0.11, cacheWrite: 1.375 };
/** After the last earlier price of the models here. */
const AT = new Date("2026-12-28T12:00:00Z");
const book = (overrides: PriceBook["overrides"]): PriceBook => ({ overrides });

for (const [form, model, expected] of [
  ["a model id", `anthropic.${SONNET}`, SONNET_REGIONAL],
  ["a model id with a date and a version", `anthropic.${HAIKU}-20251001-v1:0`, HAIKU_REGIONAL],
  ["a global profile", `global.anthropic.${SONNET}`, SONNET_GLOBAL],
  ["an EU profile", `eu.anthropic.${SONNET}`, SONNET_REGIONAL],
  ["a US profile", `us.anthropic.${SONNET}`, SONNET_REGIONAL],
  ["an APAC profile", `apac.anthropic.${SONNET}`, SONNET_REGIONAL],
  ["a profile with a version", `eu.anthropic.${HAIKU}-20251001-v1:0`, HAIKU_REGIONAL],
  ["a gateway's prefix", `bedrock/eu.anthropic.${SONNET}`, SONNET_REGIONAL],
  ["a gateway's route and region", `bedrock/eu-west-1/anthropic.${SONNET}`, SONNET_REGIONAL],
  ["a profile ARN", `${ARN}:inference-profile/eu.anthropic.${SONNET}`, SONNET_REGIONAL],
  ["a global profile ARN", `${ARN}:inference-profile/global.anthropic.${SONNET}`, SONNET_GLOBAL],
  [
    "a model ARN",
    `arn:aws:bedrock:us-east-1::foundation-model/anthropic.${SONNET}`,
    SONNET_REGIONAL,
  ],
  ["a GovCloud profile", `us-gov.anthropic.${SONNET}`, SONNET_GOVCLOUD],
  ["a GovCloud model ARN", `${GOV_ARN}::foundation-model/anthropic.${SONNET}`, SONNET_GOVCLOUD],
  [
    "a gateway's GovCloud ARN",
    `bedrock/converse/${GOV_ARN}::foundation-model/anthropic.${SONNET}`,
    SONNET_GOVCLOUD,
  ],
  ["a gateway's GovCloud region", `bedrock/us-gov-west-1/anthropic.${SONNET}`, SONNET_GOVCLOUD],
  ["capitals", `EU.Anthropic.${SONNET.toUpperCase()}`, SONNET_REGIONAL],
] as const) {
  test(`Bedrock: ${form} has the price of its model and scope`, () => {
    assert.deepEqual(priceFor(model, null, AT), expected);
  });
}

for (const [model, input, output, cachedInput, cacheWrite] of [
  ["global.anthropic.claude-opus-5-6", 4, 20, 0.2, 5],
  ["us.anthropic.claude-opus-5-6", 4.4, 22, 0.22, 5.5],
  ["us-gov.anthropic.claude-opus-5-6", 4.8, 24, 0.24, 6],
  ["global.anthropic.claude-sonnet-5-6", 2, 10, 0.1, 2.5],
  ["us.anthropic.claude-sonnet-5-6", 2.2, 11, 0.11, 2.75],
  ["us-gov.anthropic.claude-sonnet-5-6", 2.4, 12, 0.12, 3],
] as const) {
  test(`Bedrock: ${model} has its official price`, () => {
    assert.deepEqual(priceFor(model), { input, output, cachedInput, cacheWrite });
  });
}

test("Bedrock: a version without a date is not part of the model", () => {
  assert.deepEqual(priceFor("global.anthropic.claude-opus-4-6-v1"), priceFor("claude-opus-4-6"));
  assert.equal(priceFor("eu.anthropic.claude-opus-4-6-v1")?.input, 5.5);
});

test("Bedrock: a name that holds no known model has no price", () => {
  for (const model of [
    `${ARN}:application-inference-profile/a1b2c3d4e5f6`,
    `${ARN}:provisioned-model/a1b2c3d4e5f6`,
    `arn:aws:bedrock:us-east-1:123456789012:custom-model/anthropic.${SONNET}/a1b2c3d4e5f6`,
    "eu.anthropic.claude-sonnet-9",
    `eu.anthropic.${SONNET}-mini`,
    "meta.llama4-maverick-17b-instruct-v1:0",
    "eu.anthropic.",
  ]) {
    assert.equal(priceFor(model), null, model);
  }
});

test("Bedrock: a model with no regional price costs the same in each scope", () => {
  for (const model of ["claude-opus-4-1", "claude-sonnet-4", "grok-4.3"]) {
    const vendor = model.startsWith("grok") ? "xai" : "anthropic";
    assert.equal(priceFor(`us.${vendor}.${model}`)?.input, priceFor(model)?.input, model);
  }
});

test("Bedrock: OpenAI models cost 10% more in a region, and 35% more in GovCloud", () => {
  assert.equal(priceFor("global.openai.gpt-6.1-sol")?.input, 2);
  assert.deepEqual(priceFor("us.openai.gpt-6.1-sol"), {
    input: 2.2,
    output: 11,
    cachedInput: 0.11,
    cacheWrite: 2.75,
    longContext: {
      threshold: 272_000,
      input: 4.4,
      output: 16.5,
      cachedInput: 0.22,
      cacheWrite: 5.5,
    },
  });
  assert.equal(priceFor("us-gov.openai.gpt-5.4")?.input, 3.375);
});

// The model cards of AWS, and its price list for gpt-6-cyber (checked 2026-12-29): input, output,
// cache read and cache write of an in-region or US call.
for (const [model, input, output, cachedInput, cacheWrite] of [
  ["gpt-6.3-astra", 8.8, 44, 0.44, 11],
  ["gpt-6.2-astra", 8.8, 44, 0.44, 11],
  ["gpt-6.2-sol", 2.2, 11, 0.11, 2.75],
  ["gpt-6.2-cyber", 44, 220, 2.2, 55],
  ["gpt-6-cyber", 22, 110, 2.2, 27.5],
  ["gpt-5.6-cyber", 13.75, 82.5, 1.375, 17.1875],
] as const) {
  test(`Bedrock: ${model} has its official regional price`, () => {
    for (const name of [`openai.${model}`, `us.openai.${model}`]) {
      const { longContext, ...price } = priceFor(name) ?? {};
      assert.deepEqual(price, { input, output, cachedInput, cacheWrite }, name);
      // Over 272k prompt tokens: twice the input and the cache, 1.5 times the output.
      if (model !== "gpt-5.6-cyber") {
        assert.equal(longContext?.input, input * 2, name);
        assert.equal(longContext?.output, output * 1.5, name);
      }
    }
    assert.deepEqual(priceFor(`global.openai.${model}`), priceFor(model));
  });
}

test("Bedrock: gpt-5.6-cyber costs 35% more in GovCloud", () => {
  assert.deepEqual(priceFor("us-gov.openai.gpt-5.6-cyber"), {
    input: 16.875,
    output: 101.25,
    cachedInput: 1.6875,
    cacheWrite: 21.09375,
  });
});

test("Bedrock: Grok has one price for each prompt length", () => {
  assert.deepEqual(priceFor("us.xai.grok-4.7"), { input: 2.2, output: 6.6, cachedInput: 0.55 });
  assert.deepEqual(priceFor("global.xai.grok-4.7"), { input: 2, output: 6, cachedInput: 0.5 });
  assert.ok(priceFor("grok-4.7")?.longContext, "xAI itself charges more for a long prompt");
});

test("Bedrock: a long prompt pays the regional long-context price", () => {
  const usage = { input_tokens: 200_000, output_tokens: 1_000 };
  assert.equal(costFor("claude-haiku-5-5", usage), 0.1025);
  assert.equal(costFor("eu.anthropic.claude-haiku-5-5", usage), 0.11275);
});

test("Bedrock: a call has the price of its own day", () => {
  const cached = (day: string) =>
    priceFor(`eu.anthropic.${SONNET}`, null, new Date(`${day}T12:00:00Z`))?.cachedInput;
  assert.equal(cached("2026-10-06"), 0.22);
  assert.equal(cached("2026-10-07"), 0.11);
});

test("Bedrock: a project's own price wins, and no regional price is added to it", () => {
  const own = { input: 7, output: 8 };
  const sent = `eu.anthropic.${HAIKU}-20251001-v1:0`;
  for (const key of [sent, `eu.anthropic.${HAIKU}`, HAIKU]) {
    assert.deepEqual(
      resolvePrice(sent, book({ [key]: own })),
      { key, price: own, source: "custom" },
      key,
    );
  }
  const exact = { input: 1, output: 2 };
  assert.deepEqual(priceFor(sent, book({ [HAIKU]: own, [sent]: exact })), exact);
});

test("Bedrock: the key is the model of the built-in table", () => {
  const resolved = resolvePrice(`eu.anthropic.${HAIKU}-20251001-v1:0`);
  assert.equal(resolved?.key, HAIKU);
  assert.equal(resolved?.source, "built-in");
});

test("a name that is not a Bedrock name is not read as one", () => {
  for (const model of [
    ...Object.keys(MODEL_PRICES),
    `anthropic/${SONNET}`,
    `${SONNET}-20260101`,
    "ft:gpt-4o:acme::abc123",
    `my.proxy.${SONNET}`,
    "oci/xai.grok-4.6",
  ]) {
    assert.equal(bedrockCall(model), null, model);
  }
});

test("each Claude model of the table states its Bedrock prices", () => {
  // Add a new Claude model to `BEDROCK_RATES`, or its regional calls cost too little.
  const missing = Object.keys(MODEL_PRICES).filter(
    (key) => key.startsWith("claude-") && !bedrockRatesOf(key),
  );
  assert.deepEqual(missing, []);
});
