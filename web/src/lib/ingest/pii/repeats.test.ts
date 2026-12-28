import assert from "node:assert/strict";
import { test } from "node:test";
import { PII_TYPE_IDS } from "@/lib/ingest/pii/catalogue";
import { createCollector } from "@/lib/ingest/pii/collect";
import { policyOf } from "@/lib/ingest/pii/presets";
import { redactCollected } from "@/lib/ingest/pii/redact";
import type { PiiPolicy } from "@/lib/ingest/pii/types";

const policy = (over: Partial<PiiPolicy> = {}): PiiPolicy => ({
  types: new Set(PII_TYPE_IDS),
  strict: false,
  style: "label",
  salt: "salt",
  ...over,
});

/** The texts of one batch, masked together. */
async function batch(texts: string[], rules = policy()): Promise<string[]> {
  const out = [...texts];
  const collector = createCollector();
  texts.forEach((text, i) => {
    collector.text(text, (masked) => {
      out[i] = masked;
    });
  });
  await redactCollected(collector, rules);
  collector.finish();
  return out;
}

test("an address found in a field is hidden in the sentences of the batch, before and after it", async () => {
  const said = "I moved to 3 Elm Road, York YO10 4AB last week";
  const field = JSON.stringify({ address: "3 Elm Road, York YO10 4AB" });
  assert.deepEqual(await batch([said, field, said]), [
    "I moved to [ADDRESS] last week",
    '{"address":"[ADDRESS]"}',
    "I moved to [ADDRESS] last week",
  ]);
  // The same code everywhere, so that a reader sees that it is one address.
  const hashed = await batch([said, field], policy({ style: "hashed" }));
  const codes = hashed.map((text) => /\[ADDRESS_[0-9a-f]{6}\]/.exec(text)?.[0]);
  assert.ok(codes[0]);
  assert.equal(codes[0], codes[1]);
  // Also when the text comes much later in a long batch, in another chunk.
  const long = await batch([field, "x ".repeat(80_000), said]);
  assert.equal(long[2], "I moved to [ADDRESS] last week");
});

test("a full name, a phone and a postcode are hidden where they repeat", async () => {
  const fields = JSON.stringify({
    customer_name: "Ana Sousa",
    phone: "612345678",
    postcode: "LS2 7EQ",
  });
  const [, text] = await batch([fields, "Refund Ana Sousa, 612345678, near LS2 7EQ."]);
  assert.equal(text, "Refund [NAME], [PHONE], near [POSTAL_CODE].");
  const [, intro] = await batch(["my name is Mara Lindqvist", "Call Mara Lindqvist back"]);
  assert.equal(intro, "Call [NAME] back");
});

test("what is short, common or uncertain does not spread", async () => {
  const fields = JSON.stringify({
    first_name: "Summer",
    city: "Madrid",
    zip: "28013",
    dob: "2024-01-05",
    postcode: "G2",
    password: "standard",
    street: "Central",
  });
  const text = "Summer sale in Madrid, order 28013 of 2024-01-05, size G2, standard, Central";
  assert.equal((await batch([fields, text]))[1], text);
  // `name` next to an email can be a product or a company: only its field is masked.
  const thing = JSON.stringify({ name: "Blue Lamp", email: "shop@example.com" });
  assert.equal((await batch([thing, "The Blue Lamp is late"]))[1], "The Blue Lamp is late");
  // A type found by a word near it.
  const licence = "driving licence ORD-1010";
  assert.equal((await batch([licence, "Order ORD-1010 is late"]))[1], "Order ORD-1010 is late");
  // Whole words only.
  const name = JSON.stringify({ customer_name: "Ana Sousa" });
  assert.equal((await batch([name, "Mariana Sousa, Ana Sousas"]))[1], "Mariana Sousa, Ana Sousas");
});

test("a type that is off, a never-mask value and a project's own field do not spread", async () => {
  const field = JSON.stringify({ address: "3 Elm Road, York" });
  const said = "Send it to 3 Elm Road, York please";
  const off = policyOf(
    { preset: "standard", overrides: { ADDRESS: false }, maskStyle: "label" },
    "salt",
  );
  assert.deepEqual(await batch([field, said], off), [field, said]);
  const kept = policyOf(
    {
      preset: "standard",
      overrides: {},
      maskStyle: "label",
      rules: [
        { kind: "allow", values: ["3 Elm Road, York"] },
        { kind: "fields", label: "PLAN", values: ["plan"] },
      ],
    },
    "salt",
  );
  assert.deepEqual(await batch([field, said], kept), [field, said]);
  const plan = '{"plan":"Gold Yearly 2026"}';
  assert.equal(
    (await batch([plan, "Gold Yearly 2026 is new"], kept))[1],
    "Gold Yearly 2026 is new",
  );
});
