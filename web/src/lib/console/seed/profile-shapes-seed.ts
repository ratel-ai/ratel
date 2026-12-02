import {
  renderAgentHostOtlp,
  renderContentOffOtlp,
  type ShapeResult,
} from "@/lib/console/seed/profile-shapes-otlp";
import { replaceProject } from "@/lib/console/seed/replace-project";
import { createSeedKey, sendSeedTraces } from "@/lib/console/seed/site-copilot-seed";
import { enqueueBuildTraceTurnsJob } from "@/lib/ledger/turns/queries";
import { getDb } from "@/lib/platform/db/client";

/**
 * Seed the two projects that are not a chat with its words (RTL-410): an agent host shaped
 * like Beluga MCP and a support chat with content capture off, sent through the traces route
 * in-process like the Site Copilot seed. Idempotent per slug; nothing is drained here.
 */

type SeedDb = ReturnType<typeof getDb>;

export const PROFILE_SHAPES = [
  { slug: "agent-host-seed", name: "Agent host (seed)", render: renderAgentHostOtlp },
  {
    slug: "content-off-seed",
    name: "Support chat, content off (seed)",
    render: renderContentOffOtlp,
  },
] as const;

export interface SeededShape {
  slug: string;
  projectId: string;
  rendered: Omit<ShapeResult, "bodies">;
  accepted: Record<string, number>;
}

export async function seedProfileShapes(
  input: { organizationId: string; anchorMs?: number },
  db: SeedDb = getDb(),
): Promise<SeededShape[]> {
  const anchorMs = input.anchorMs ?? Date.now();
  const out: SeededShape[] = [];
  for (const shape of PROFILE_SHAPES) {
    const project = await replaceProject(db, {
      organizationId: input.organizationId,
      slug: shape.slug,
      name: shape.name,
      isDemo: true,
    });
    const apiKey = await createSeedKey(project.id, db, `${shape.slug}-key`);
    const rendered = shape.render({ anchorMs });
    const accepted: Record<string, number> = {};
    for (const body of rendered.bodies) {
      for (const [key, n] of Object.entries(await sendSeedTraces(apiKey, body, db))) {
        accepted[key] = (accepted[key] ?? 0) + n;
      }
    }
    await enqueueBuildTraceTurnsJob(project.id, db, { reading: "manual" });
    out.push({
      slug: shape.slug,
      projectId: project.id,
      rendered: { runs: rendered.runs, spans: rendered.spans },
      accepted,
    });
  }
  return out;
}
