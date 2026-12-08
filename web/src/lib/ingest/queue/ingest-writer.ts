import { getConfig } from "@/config";
import { composition } from "@/lib/composition/ports";
import type { KafkaWriter } from "@/lib/ingest/queue/kafka/kafka-queue";
import { getProjectById } from "@/lib/platform/projects/queries";
import { writeTopicFor } from "./write-topic";
import type { IngestWriterDeps } from "./writer";

let opened: Promise<KafkaWriter> | undefined;

/**
 * What the ingest routes take to write to Kafka (`INGEST_KAFKA_WRITE`, ADR-0010). The driver loads
 * on the first publish, so with the switch off no Kafka module is ever imported, whatever
 * `INGEST_QUEUE` says.
 */
export function ingestWriterRouteDeps(): IngestWriterDeps {
  return {
    enabled: () => getConfig().ingest.kafka.write,
    async publish(envelope) {
      const { ingest } = getConfig();
      const topic = await writeTopicFor(
        envelope.organizationId,
        ingest.kafka.writeTopic ?? "",
        composition.ingestTopicFor,
      );
      await (await kafkaWriter()).publish(topic, envelope);
    },
    async organizationIdOf(projectId) {
      const project = await getProjectById(projectId);
      if (!project) throw new Error(`project ${projectId} not found`);
      return project.organizationId;
    },
  };
}

async function kafkaWriter(): Promise<KafkaWriter> {
  opened ??= (async () => {
    const { openKafkaWriter } = await import("@/lib/ingest/queue/kafka/open");
    return openKafkaWriter(getConfig().ingest);
  })();
  try {
    return await opened;
  } catch (error) {
    opened = undefined;
    throw error;
  }
}

/** Tests only: the next publish opens the configured writer again. */
export async function resetIngestWriterForTests(): Promise<void> {
  const writer = opened;
  opened = undefined;
  await (await writer?.catch(() => undefined))?.close();
}
