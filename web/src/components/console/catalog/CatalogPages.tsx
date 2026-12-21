import { buttonVariants } from "@ratel/design-system/button-variants";
import { Plus } from "lucide-react";
import Link from "next/link";
import { cache } from "react";
import { loadSkillsCatalog, loadToolsCatalog } from "@/lib/console/catalog/load";
import type { Organization } from "@/lib/platform/organizations";
import type { Project } from "@/lib/platform/projects/schema";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { loadModelsPage, loadPrompts } from "@/lib/views/agent-config/load";
import type { AgentConfigData } from "./agent-config/AgentConfigPane";
import { CatalogHome } from "./CatalogHome";
import { CATALOG_DESCRIPTION } from "./CatalogSkeleton";
import { NewCatalogItemMenu } from "./NewCatalogItemMenu";
import { SkillsCatalog } from "./SkillsCatalog";
import { ToolsCatalog } from "./ToolsCatalog";

/**
 * The Catalog pages' bodies (DESIGN.md), rendered by the route files under the header they draw.
 * Each one loads on the server and hands a client view the rows and the server's "now".
 */

/** `/catalogs`' one line: with Prompts and Models when the tree has them. */
export function catalogHomeDescription(agentConfig: boolean): string {
  return agentConfig
    ? "Every tool, skill, prompt and model your agent uses, and how each one reaches it."
    : CATALOG_DESCRIPTION;
}

/** `/catalogs`' header action: a new item of any kind, or a new skill without Prompts and Models. */
export function CatalogHomeActions({
  projectId,
  agentConfig,
}: {
  projectId: string;
  agentConfig: boolean;
}) {
  const root = `/project/${encodeURIComponent(projectId)}`;
  return agentConfig ? (
    <NewCatalogItemMenu root={root} />
  ) : (
    <Link
      href={`${root}/catalogs/skills?new=1`}
      className={buttonVariants({ variant: "secondary" })}
    >
      <Plus aria-hidden strokeWidth={1.5} />
      New skill
    </Link>
  );
}

/** `/catalogs`: the tree of every tool and skill, the picked one beside it. */
export async function CatalogHomeBody({
  project,
  organization,
}: {
  project: Project;
  organization: Organization;
}) {
  const [tools, skills, agentConfig] = await Promise.all([
    loadToolsCatalog(project.id),
    loadSkillsCatalog(project.id, organization, { bodies: false }),
    readAgentConfig(project.id),
  ]);
  return (
    <CatalogHome
      projectId={project.id}
      now={new Date().toISOString()}
      tools={tools}
      skills={skills}
      agentConfig={agentConfig}
    />
  );
}

/** `/catalogs/tools`. */
export async function ToolsCatalogBody({ project }: { project: Project }) {
  const data = await loadToolsCatalog(project.id);
  return <ToolsCatalog projectId={project.id} now={new Date().toISOString()} data={data} />;
}

/** `/catalogs/skills`. */
export async function SkillsCatalogBody({
  project,
  organization,
}: {
  project: Project;
  organization: Organization;
}) {
  const data = await loadSkillsCatalog(project.id, organization);
  return (
    <SkillsCatalog
      projectId={project.id}
      projectSlug={project.slug}
      now={new Date().toISOString()}
      data={data}
    />
  );
}

/**
 * Prompts and Models for the home's tree; a failed read leaves them out. Once per request (React
 * `cache`): the home's header (its line and its action) and its tree read them.
 */
export const readAgentConfig = cache(
  async (projectId: string): Promise<AgentConfigData | null> =>
    loadOrFallback({
      operation: "catalog_agent_config",
      distinctId: `project:${projectId}`,
      fallback: null,
      load: async () => {
        const [prompts, models] = await Promise.all([
          loadPrompts(projectId),
          loadModelsPage(projectId),
        ]);
        return { prompts, models };
      },
    }),
);
