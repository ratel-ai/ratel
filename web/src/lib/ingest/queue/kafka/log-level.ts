export type KafkaLogLevel = "silent" | "error" | "warn" | "info" | "debug";

/** One line of `@confluentinc/kafka-javascript`: librdkafka's log, and the client's own errors. */
export interface ConfluentLogLine {
  level: "error" | "warn" | "info" | "debug";
  message: string;
}

/**
 * The broker errors that only say the consumer group changes, as librdkafka names them
 * (`rd_kafka_err2str`): a rebalance, a member the coordinator has dropped, a coordinator that moved
 * or loads. librdkafka rejoins by itself after each.
 */
const MEMBERSHIP_ERRORS = [
  "Broker: Group rebalance in progress",
  "Broker: Unknown member",
  "Broker: Specified group generation id is not valid",
  "Broker: Not coordinator",
  "Broker: Coordinator load in progress",
  "Broker: Coordinator not available",
];

/**
 * The level of a client line in our logs (#752): a change of the consumer group is a warning, so
 * the error logs keep only what someone must act on: a broker that is down, a connection that fails
 * or times out, and every other error.
 */
export function confluentLogLevel({ level, message }: ConfluentLogLine): KafkaLogLevel {
  if (level !== "error") return level;
  return MEMBERSHIP_ERRORS.some((error) => message.includes(error)) ? "warn" : "error";
}
