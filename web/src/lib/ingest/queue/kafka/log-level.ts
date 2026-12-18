import { logLevel } from "kafkajs";

export type KafkaLogLevel = "silent" | "error" | "warn" | "info" | "debug";

/** One KafkaJS log line, the fields the level depends on. */
export interface KafkaLogLine {
  level: logLevel;
  message: string;
  /** The broker's error of a `Response …` line. */
  error?: unknown;
}

const LEVELS: Record<logLevel, KafkaLogLevel> = {
  [logLevel.NOTHING]: "silent",
  [logLevel.ERROR]: "error",
  [logLevel.WARN]: "warn",
  [logLevel.INFO]: "info",
  [logLevel.DEBUG]: "debug",
};

/**
 * The broker errors that only say the consumer group changes: a rebalance, a member the
 * coordinator has dropped, a coordinator that moved or loads. The consumer joins again by itself.
 */
const MEMBERSHIP_ERRORS = [
  "The group is rebalancing, so a rejoin is needed",
  "The coordinator is not aware of this member",
  "Specified group generation id is not valid",
  "This is not the correct coordinator for this group",
  "The coordinator is loading and hence can't process requests",
  "The group coordinator is not available",
];

/** The requests of group membership, as KafkaJS names them in `Response <name>(key: …)`. */
const MEMBERSHIP_RESPONSE =
  /^Response (GroupCoordinator|Heartbeat|OffsetCommit|LeaveGroup|JoinGroup|SyncGroup)\(/;
const RESTARTING = /^Restarting the consumer in \d+ms$/;
const REJOINING = "The coordinator is not aware of this member, re-joining the group";
const CRASH = /^Crash: \w+: (.*)$/;

/**
 * The level of a KafkaJS line in our logs. KafkaJS logs the normal changes of a consumer group
 * (rebalances, rejoins, the restart after a crash) as errors; they are warnings here, so the error
 * logs keep only what someone must act on: a fetch that times out, a broker that refuses the
 * connection, a request the broker refuses for another reason.
 */
export function kafkaLogLevel({ level, message, error }: KafkaLogLine): KafkaLogLevel {
  const mapped = LEVELS[level] ?? "error";
  if (mapped !== "error") return mapped;
  return isMembershipChange(message, error) ? "warn" : "error";
}

function isMembershipChange(message: string, error: unknown): boolean {
  if (RESTARTING.test(message) || message === REJOINING) return true;
  if (MEMBERSHIP_RESPONSE.test(message)) return isMembershipError(error);
  const crash = CRASH.exec(message);
  return crash ? isMembershipError(crash[1]) : false;
}

function isMembershipError(error: unknown): boolean {
  return typeof error === "string" && MEMBERSHIP_ERRORS.includes(error);
}

/** One line of `@confluentinc/kafka-javascript`: librdkafka's log, and the client's own errors. */
export interface ConfluentLogLine {
  level: "error" | "warn" | "info" | "debug";
  message: string;
}

/**
 * The same membership errors as `MEMBERSHIP_ERRORS`, as librdkafka names them
 * (`rd_kafka_err2str`). librdkafka rejoins by itself after each.
 */
const LIBRDKAFKA_MEMBERSHIP_ERRORS = [
  "Broker: Group rebalance in progress",
  "Broker: Unknown member",
  "Broker: Specified group generation id is not valid",
  "Broker: Not coordinator",
  "Broker: Coordinator load in progress",
  "Broker: Coordinator not available",
];

/**
 * The level of a `@confluentinc/kafka-javascript` line in our logs, by the rule of
 * `kafkaLogLevel`: a change of the consumer group is a warning; a broker that is down, a
 * connection that fails or times out, and every other error stay errors.
 */
export function confluentLogLevel({ level, message }: ConfluentLogLine): KafkaLogLevel {
  if (level !== "error") return level;
  return LIBRDKAFKA_MEMBERSHIP_ERRORS.some((error) => message.includes(error)) ? "warn" : "error";
}
