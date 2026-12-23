import assert from "node:assert/strict";
import { test } from "node:test";
import { confluentLogLevel } from "./log-level";

test("librdkafka's group membership errors are warnings", () => {
  for (const reason of [
    "Broker: Group rebalance in progress",
    "Broker: Unknown member",
    "Broker: Specified group generation id is not valid",
    "Broker: Not coordinator",
    "Broker: Coordinator load in progress",
    "Broker: Coordinator not available",
  ]) {
    assert.equal(
      confluentLogLevel({ level: "error", message: `Commit failed: ${reason}` }),
      "warn",
      reason,
    );
  }
});

test("librdkafka's broker-down and connection errors stay errors", () => {
  for (const message of [
    "Error: Local: All broker connections are down",
    "Error: Local: Broker transport failure",
    "[thrd:localhost:9092/bootstrap]: localhost:9092/bootstrap: Connect to ipv4#127.0.0.1:9092 failed: Connection refused (after 0ms in state CONNECT)",
    "[thrd:sasl_ssl://b-1.kafka:9098/1]: sasl_ssl://b-1.kafka:9098/1: 1 request(s) timed out: disconnect (average rtt 8021.000ms)",
    "[thrd:ssl://b-1.kafka:9094/1]: ssl://b-1.kafka:9094/1: SSL handshake failed: certificate verify failed",
    "Error: Broker: Topic authorization failed",
  ]) {
    assert.equal(confluentLogLevel({ level: "error", message }), "error", message);
  }
});

test("librdkafka's warnings and lower keep their level", () => {
  assert.equal(
    confluentLogLevel({ level: "warn", message: "Connection attempt 1 failed" }),
    "warn",
  );
  assert.equal(confluentLogLevel({ level: "info", message: "Partitions assigned" }), "info");
  assert.equal(confluentLogLevel({ level: "debug", message: "Fetch" }), "debug");
});
