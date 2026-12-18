import assert from "node:assert/strict";
import { test } from "node:test";
import { logLevel } from "kafkajs";
import { confluentLogLevel, kafkaLogLevel } from "./log-level";

const error = (message: string, fields: { error?: string } = {}) =>
  kafkaLogLevel({ level: logLevel.ERROR, message, error: fields.error });

test("group membership responses with a rejoin error are warnings", () => {
  for (const request of [
    "Heartbeat(key: 12, version: 3)",
    "OffsetCommit(key: 8, version: 5)",
    "GroupCoordinator(key: 10, version: 2)",
    "LeaveGroup(key: 13, version: 3)",
    "JoinGroup(key: 11, version: 5)",
    "SyncGroup(key: 14, version: 3)",
  ]) {
    for (const reason of [
      "The group is rebalancing, so a rejoin is needed",
      "The coordinator is not aware of this member",
      "Specified group generation id is not valid",
      "This is not the correct coordinator for this group",
      "The coordinator is loading and hence can't process requests",
      "The group coordinator is not available",
    ]) {
      assert.equal(
        error(`Response ${request}`, { error: reason }),
        "warn",
        `${request}: ${reason}`,
      );
    }
  }
});

test("the consumer's own rejoin and restart lines are warnings", () => {
  assert.equal(error("The coordinator is not aware of this member, re-joining the group"), "warn");
  assert.equal(error("Restarting the consumer in 2000ms"), "warn");
  assert.equal(error("Restarting the consumer in 1860ms"), "warn");
  assert.equal(
    error("Crash: KafkaJSNonRetriableError: The coordinator is not aware of this member"),
    "warn",
  );
  assert.equal(
    error("Crash: KafkaJSProtocolError: The group is rebalancing, so a rejoin is needed"),
    "warn",
  );
});

test("failures to act on stay errors", () => {
  assert.equal(
    error("Crash: KafkaJSNumberOfRetriesExceeded: Request Fetch(key: 1, version: 11) timed out"),
    "error",
  );
  assert.equal(error("Connection timeout"), "error");
  assert.equal(error("Connection error: connect ECONNREFUSED 10.0.0.1:9098"), "error");
  assert.equal(
    error("Response Fetch(key: 1, version: 11)", { error: "Request timed out" }),
    "error",
  );
  // A membership request that fails for another reason (authorization, a broken broker).
  assert.equal(
    error("Response Heartbeat(key: 12, version: 3)", {
      error: "Not authorized to access group: Group authorization failed",
    }),
    "error",
  );
  assert.equal(error("Crash: KafkaJSError: The group is rebalancing, but something else"), "error");
});

test("other levels keep their own level", () => {
  assert.equal(kafkaLogLevel({ level: logLevel.WARN, message: "Response without match" }), "warn");
  assert.equal(
    kafkaLogLevel({ level: logLevel.INFO, message: "Consumer has joined the group" }),
    "info",
  );
  assert.equal(kafkaLogLevel({ level: logLevel.DEBUG, message: "Request Fetch" }), "debug");
  assert.equal(kafkaLogLevel({ level: logLevel.NOTHING, message: "" }), "silent");
});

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
