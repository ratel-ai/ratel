import assert from "node:assert/strict";
import { test } from "node:test";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import { PII_TYPE_IDS } from "@/lib/ingest/pii/catalogue";
import { createCollector } from "@/lib/ingest/pii/collect";
import { policyOf } from "@/lib/ingest/pii/presets";
import { redactCollected } from "@/lib/ingest/pii/redact";
import { redactSpans } from "@/lib/ingest/pii/telemetry";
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
    full_name: "Ana Sousa",
    phone: "612345678",
    postcode: "LS2 7EQ",
  });
  const [, text] = await batch([fields, "Refund Ana Sousa, 612345678, near LS2 7EQ."]);
  assert.equal(text, "Refund [NAME], [PHONE], near [POSTAL_CODE].");
  // An assistant introduces itself in the same words.
  const intro = ["my name is Site Copilot", "Ask Site Copilot for help"];
  assert.deepEqual(await batch(intro), ["my name is [NAME]", "Ask Site Copilot for help"]);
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
  const name = JSON.stringify({ full_name: "Ana Sousa", email: "[EMAIL]", phone: "612345678" });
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

test("a company, an app, a unit or a warehouse in a personal field is masked there only", async () => {
  const cases: [field: Record<string, unknown>, text: string][] = [
    [{ client_name: "Claude Desktop", redirect_uris: [] }, "Connected from Claude Desktop today"],
    [{ customer_name: "Blue Bottle Coffee", email: "a@b.co" }, "Blue Bottle Coffee beans 250g"],
    [{ contact_name: "Customer Service" }, "Please reach Customer Service"],
    [{ display_name: "TikTok Ads", email: "a@b.co" }, "Spend on TikTok Ads rose"],
    [{ address: "3 Elm Road, York", address2: "Suite 200" }, "The kickoff is in Suite 200"],
    [{ address: "Suite 200 North Wing" }, "Meet in Suite 200 North Wing"],
    [{ ship_to: "Warehouse 3" }, "Stock moved from Warehouse 3 to Warehouse 4"],
    [{ ship_to: "2 large boxes" }, "Pack it in 2 large boxes"],
    [{ postcode: "Zone 4" }, "Trains in Zone 4 are late"],
    [{ postcode: "1234 ab" }, "We sold 1234 ab units"],
    [{ mobile: 1700000000 }, "Created at 1700000000"],
  ];
  for (const [field, text] of cases) {
    assert.equal((await batch([JSON.stringify(field), text]))[1], text, text);
  }
  // Cut JSON: no brace says that the email and the name are one record's.
  const log = 'log "email": "a@b.co", "full_name": "Ad Network"';
  assert.equal((await batch([log, "The Ad Network is up"]))[1], "The Ad Network is up");
});

test("a value found in a span is not looked for in names, ids and URLs of the batch", async () => {
  const span = (attributes: Record<string, unknown>): DecodedSpan =>
    ({
      name: "invoke_agent Ana Sousa",
      attributes: { "gen_ai.agent.name": "Ana Sousa", ...attributes },
      events: [],
      links: [],
      resourceAttributes: { "service.name": "Ana Sousa" },
    }) as unknown as DecodedSpan;
  const person = JSON.stringify({ full_name: "Ana Sousa", email: "a@b.co", phone: "612345678" });
  const kept = {
    "app.order_id": "612345678",
    "url.full": "https://shop.example/o/612345678",
    "gen_ai.response.id": "612345678",
  };
  const first = span({ "gen_ai.tool.call.result": person });
  const second = span({
    ...kept,
    "gen_ai.input.messages": [{ role: "user", content: "I am Ana Sousa, call 612345678" }],
    "gen_ai.tool.call.arguments": JSON.stringify({
      order_id: "612345678",
      agent: { name: "Ana Sousa" },
      to: "Ana Sousa",
      note: "see https://shop.example/o/612345678 or 612345678",
    }),
  });
  await redactSpans([first, second], policy());
  assert.equal(second.name, "invoke_agent Ana Sousa");
  assert.equal(second.attributes["gen_ai.agent.name"], "Ana Sousa");
  assert.deepEqual(second.resourceAttributes, { "service.name": "Ana Sousa" });
  for (const [key, value] of Object.entries(kept)) assert.equal(second.attributes[key], value, key);
  assert.deepEqual(second.attributes["gen_ai.input.messages"], [
    { role: "user", content: "I am [NAME], call [PHONE]" },
  ]);
  assert.deepEqual(JSON.parse(String(second.attributes["gen_ai.tool.call.arguments"])), {
    order_id: "612345678",
    agent: { name: "Ana Sousa" },
    to: "[NAME]",
    note: "see https://shop.example/o/612345678 or [PHONE]",
  });
});

test("a street with its number spreads from every field for one", async () => {
  for (const [field, value] of [
    ["address", "3 Elm Road"],
    ["street", "Calle Mayor 12"],
    ["ship_to", "3 Elm Road, York"],
    ["address_line1", "221B Baker Street"],
  ]) {
    const [, text] = await batch([JSON.stringify({ [field]: value }), `Send it to ${value} now`]);
    assert.equal(text, "Send it to [ADDRESS] now", field);
  }
});

test("a value has one code with the punctuation around it or without", async () => {
  const codes = async (field: Record<string, string>, text: string) => {
    const [a, b] = await batch([JSON.stringify(field), text], policy({ style: "hashed" }));
    return [/\[\w+\]/.exec(a)?.[0], b];
  };
  const [address, moved] = await codes(
    { address: "3 Elm Road, York." },
    "I moved to 3 Elm Road, York. Thanks",
  );
  assert.equal(moved, `I moved to ${address}. Thanks`);
  const [phone, ring] = await codes(
    { phone: "(555) 010-9999 ext 12" },
    "ring (555) 010-9999 ext 12 please",
  );
  assert.equal(ring, `ring ${phone} please`);
});

test("many values that start with the same word do not slow a long text down", async () => {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const people = Array.from({ length: 2000 }, (_, i) => ({
    full_name: `the ${"q".repeat(1 + (i % 150))}${letters[i % 26]}${letters[Math.floor(i / 26) % 26]}`,
    email: "a@b.co",
  }));
  const started = performance.now();
  await batch([JSON.stringify(people), "the ".repeat(250_000)]);
  const ms = performance.now() - started;
  assert.ok(ms < 4000, `took ${Math.round(ms)} ms`);
});
