import type { CompositionPorts } from "@/lib/contracts/composition";

/**
 * The topic the writer publishes an organization's request to (ADR-0010): the edition's answer,
 * else the configured topic. A failing edition hook rejects, so the route answers 503 rather
 * than write to a topic that another deployment does not read.
 */
export async function writeTopicFor(
  organizationId: string,
  configured: string,
  editionTopic: CompositionPorts["ingestTopicFor"],
): Promise<string> {
  return (await editionTopic?.(organizationId)) ?? configured;
}
