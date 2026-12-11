import assert from "node:assert/strict";
import { test } from "node:test";
import { attributeMappingIngest } from "@/lib/ingest/attribute-mappings/ingest";
import { geoIngest } from "@/lib/ingest/geo/ingest";
import { propertyIngest } from "@/lib/ingest/properties/ingest";
import { spanEnrichment as enrichmentOver } from "./span-enrichment";

// No query runs here: a stand-in for the database is enough.
const spanEnrichment = () => enrichmentOver({} as never);

/**
 * Every path that stores spans (the route, the Postgres queue's worker, the Kafka consumer) takes
 * its enrichment from here. RTL-1774: the Kafka consumer wired its own and left out the property
 * capture, so no Kafka-ingested project listed a trace property.
 */

test("the enrichment records the trace property keys of every stored export", () => {
  assert.equal(spanEnrichment().traces.properties, propertyIngest.capture);
});

test("the enrichment reads the project's own attribute keys", () => {
  assert.equal(spanEnrichment().traces.attributeMappings, attributeMappingIngest.mappings);
});

test("the enrichment locates every stored export", () => {
  assert.equal(spanEnrichment().traces.locate, geoIngest.locate);
});

test("the gen_ai log join reads the same store the spans write to", () => {
  const { traces, logs } = spanEnrichment();
  assert.equal(logs.genAiLogJoin.store, traces.genAiLogs);
  assert.equal(logs.genAiLogJoin.modelPricing, traces.modelPricing);
  assert.equal(logs.otlpRawCapture, traces.otlpRawCapture);
});
