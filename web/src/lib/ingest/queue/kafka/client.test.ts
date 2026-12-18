import assert from "node:assert/strict";
import { test } from "node:test";
import { createKafkaClient, iamTokenProvider } from "./client";

test("the MSK IAM callback gives the signed token, its expiry as the lifetime, and a principal", async () => {
  const expiryTime = Date.parse("2026-12-17T12:15:00Z");
  const regions: string[] = [];
  const provide = await iamTokenProvider("eu-west-1", async ({ region }) => {
    regions.push(region);
    return { token: "signed-token", expiryTime };
  });
  assert.deepEqual(await provide(), {
    value: "signed-token",
    lifetime: expiryTime,
    principal: "ratel-ingest",
  });
  // Each refresh signs a new token.
  await provide();
  assert.deepEqual(regions, ["eu-west-1", "eu-west-1"]);
});

test("MSK IAM needs a region", async () => {
  await assert.rejects(
    iamTokenProvider(undefined, async () => ({ token: "", expiryTime: 0 })),
    /INGEST_KAFKA_SECURITY=iam needs INGEST_KAFKA_REGION/,
  );
});

test("the client is kafkajs unless confluent is named", async () => {
  const brokers = ["localhost:9092"];
  assert.equal((await createKafkaClient({ brokers, security: "plaintext" })).kind, "kafkajs");
  assert.equal(
    (await createKafkaClient({ brokers, security: "plaintext", client: "kafkajs" })).kind,
    "kafkajs",
  );
  for (const security of ["plaintext", "tls", "iam"] as const) {
    const client = await createKafkaClient({
      brokers,
      security,
      region: "eu-west-1",
      client: "confluent",
    });
    assert.equal(client.kind, "confluent", security);
  }
});
