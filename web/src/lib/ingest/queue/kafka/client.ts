import * as tls from "node:tls";
import type { KafkaJS as Confluent } from "@confluentinc/kafka-javascript";
import { getLogger } from "@/lib/platform/logger";
import { type ConfluentLogLine, confluentLogLevel } from "./log-level";

const logger = getLogger("ingest:kafka");

export type KafkaSecurity = "plaintext" | "tls" | "iam";

export interface KafkaConnection {
  brokers: string[];
  security: KafkaSecurity;
  /** The AWS region of `iam`. */
  region?: string;
}

/**
 * `@confluentinc/kafka-javascript` through its KafkaJS-compatible API, librdkafka underneath
 * (ADR-0031).
 */
export type KafkaClient = Confluent.Kafka;

const CLIENT_ID = "ratel-ingest";
const CONNECTION_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 8_000;
// A publish answers within 10 s (ADR-0010), so the client gives up before that.
const RETRY = { initialRetryTime: 200, maxRetryTime: 2_000, retries: 4 };

/** Loads the native client only here, so a process without `INGEST_QUEUE=kafka` never loads it. */
export async function createKafkaClient({
  brokers,
  security,
  region,
}: KafkaConnection): Promise<KafkaClient> {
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
    // the certificates Node trusts (with NODE_EXTRA_CA_CERTS).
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

type SignAuthToken = (options: {
  region: string;
}) => Promise<{ token: string; expiryTime: number }>;

/**
 * Amazon MSK's IAM login: the OAUTHBEARER callback, a token signed by the AWS credential chain (the
 * task role). librdkafka needs the token's lifetime (its expiry, Unix milliseconds) to refresh it
 * in time, and a principal; MSK reads the principal from the signature, so the name here is only a
 * label.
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
