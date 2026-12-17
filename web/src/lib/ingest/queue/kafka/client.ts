import * as tls from "node:tls";
import type { KafkaJS as Confluent } from "@confluentinc/kafka-javascript";
import { Kafka, type KafkaConfig, logLevel } from "kafkajs";
import { getLogger } from "@/lib/platform/logger";
import { type ConfluentLogLine, confluentLogLevel, kafkaLogLevel } from "./log-level";

const logger = getLogger("ingest:kafka");

export type KafkaSecurity = "plaintext" | "tls" | "iam";
/** `INGEST_KAFKA_CLIENT` (ADR-0031). */
export type KafkaClientKind = "kafkajs" | "confluent";

export interface KafkaConnection {
  brokers: string[];
  security: KafkaSecurity;
  /** The AWS region of `iam`. */
  region?: string;
  /** Absent: `kafkajs`. */
  client?: KafkaClientKind;
}

/** One of the two clients. Both use the same groups, offsets and record keys. */
export type KafkaClient =
  | { kind: "kafkajs"; kafka: Kafka }
  | { kind: "confluent"; kafka: Confluent.Kafka };

const CLIENT_ID = "ratel-ingest";
const CONNECTION_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 8_000;
// A publish answers within 10 s (ADR-0010), so the client gives up before that.
const RETRY = { initialRetryTime: 200, maxRetryTime: 2_000, retries: 4 };

export async function createKafkaClient(connection: KafkaConnection): Promise<KafkaClient> {
  return connection.client === "confluent"
    ? { kind: "confluent", kafka: await confluentClient(connection) }
    : { kind: "kafkajs", kafka: await kafkajsClient(connection) };
}

async function kafkajsClient({ brokers, security, region }: KafkaConnection): Promise<Kafka> {
  return new Kafka({
    clientId: CLIENT_ID,
    brokers,
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    requestTimeout: REQUEST_TIMEOUT_MS,
    retry: RETRY,
    logLevel: logLevel.WARN,
    logCreator: () => (entry) => {
      const { message, error, groupId, broker } = entry.log;
      // Rebalances and rejoins are warnings: KafkaJS logs them as errors (log-level.ts).
      const level = kafkaLogLevel({ level: entry.level, message, error });
      if (level === "silent") return;
      logger[level]({ error, groupId, broker }, message);
    },
    ...(security === "plaintext" ? {} : { ssl: true }),
    ...(security === "iam" ? { sasl: await iamSasl(region) } : {}),
  });
}

/**
 * `@confluentinc/kafka-javascript` through its KafkaJS-compatible API: librdkafka underneath, loaded
 * only when chosen, so the default path never loads the native binary.
 */
async function confluentClient({
  brokers,
  security,
  region,
}: KafkaConnection): Promise<Confluent.Kafka> {
  const { KafkaJS } = await import("@confluentinc/kafka-javascript");
  const sasl =
    security === "iam"
      ? { mechanism: "oauthbearer" as const, oauthBearerProvider: await iamTokenProvider(region) }
      : undefined;
  return new KafkaJS.Kafka({
    kafkaJS: {
      clientId: CLIENT_ID,
      brokers,
      connectionTimeout: CONNECTION_TIMEOUT_MS,
      requestTimeout: REQUEST_TIMEOUT_MS,
      retry: RETRY,
      logLevel: KafkaJS.logLevel.WARN,
      logger: confluentLogger(),
      ...(security === "plaintext" ? {} : { ssl: true }),
      ...(sasl ? { sasl } : {}),
    },
    // librdkafka's TLS does not read Node's trust store, and the image has no system one: it gets
    // the certificates Node trusts (with NODE_EXTRA_CA_CERTS), so both clients trust the same CAs.
    ...(security === "plaintext" ? {} : { "ssl.ca.pem": trustedCertificates().join("\n") }),
    // An idle connection that the broker closes (MSK does after 10 min) is not an error.
    "log.connection.close": false,
  });
}

/** What Node's own TLS trusts: its bundled CAs and NODE_EXTRA_CA_CERTS (Node 22.15+). */
function trustedCertificates(): readonly string[] {
  const node = tls as { getCACertificates?: (type: "default") => string[] };
  return node.getCACertificates?.("default") ?? tls.rootCertificates;
}

/** Amazon MSK's IAM login: a token signed by the AWS credential chain (the task role). */
async function iamSasl(region: string | undefined): Promise<KafkaConfig["sasl"]> {
  const provider = await iamTokenProvider(region);
  return { mechanism: "oauthbearer", oauthBearerProvider: provider };
}

type SignAuthToken = (options: {
  region: string;
}) => Promise<{ token: string; expiryTime: number }>;

/**
 * The OAUTHBEARER callback of MSK IAM. librdkafka needs the token's lifetime (its expiry, Unix
 * milliseconds) to refresh it in time, and a principal; MSK reads the principal from the signature,
 * so the name here is only a label.
 */
export async function iamTokenProvider(
  region: string | undefined,
  sign?: SignAuthToken,
): Promise<() => Promise<Confluent.OauthbearerProviderResponse>> {
  if (!region) throw new Error("INGEST_KAFKA_SECURITY=iam needs INGEST_KAFKA_REGION");
  const signToken = sign ?? (await import("aws-msk-iam-sasl-signer-js")).generateAuthToken;
  return async () => {
    const { token, expiryTime } = await signToken({ region });
    return { value: token, lifetime: expiryTime, principal: CLIENT_ID };
  };
}

/**
 * librdkafka's log lines, at the level log-level.ts gives them. `watch` sees every line first: a
 * consumer reads its own lines for a fatal error.
 */
export function confluentLogger(watch?: (line: ConfluentLogLine) => void): Confluent.Logger {
  const write =
    (level: ConfluentLogLine["level"]) =>
    (message: string, extra?: { fac?: string; name?: string }) => {
      watch?.({ level, message });
      const mapped = confluentLogLevel({ level, message });
      if (mapped === "silent") return;
      logger[mapped]({ facility: extra?.fac, client: extra?.name }, message);
    };
  const instance: Confluent.Logger = {
    error: write("error"),
    warn: write("warn"),
    info: write("info"),
    debug: write("debug"),
    namespace: () => instance,
    setLogLevel: () => undefined,
  };
  return instance;
}
