import assert from "node:assert/strict";
import { test } from "node:test";
import { logLevel } from "kafkajs";
import { kafkaLogLevel } from "./log-level";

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
