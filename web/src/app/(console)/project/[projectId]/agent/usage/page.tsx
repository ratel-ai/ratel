import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AgentSectionSkeleton } from "@/components/console/agent/AgentSkeletons";
import { AgentUsageView } from "@/components/console/agent/AgentUsage";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { FeatureOff } from "@/components/console/shell/FeatureOff";
import { agentsEnabled } from "@/lib/agents/gate";
import { agentSectionLinks } from "@/lib/agents/sections";
import { readAgentUsage } from "@/lib/agents/usage/actions";
import { agentUsageByAgent } from "@/lib/agents/usage/store";
import { composition } from "@/lib/composition";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { getDb } from "@/lib/platform/db/client";
import { dbConfigured } from "@/lib/platform/db/request";
import { checkAgentBudget } from "@/lib/platform/entitlements";
import { showsTurnOnState } from "@/lib/platform/experimental-features";

export const metadata = { title: "Agent usage" };

type AgentUsagePageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ window?: string }>;
};

/**
 * The agents' tokens and cost per agent (admins), and the limit state with the edition's upsell.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function AgentUsagePage(props: AgentUsagePageProps) {
  return (
    <Suspense fallback={<AgentSectionSkeleton section="usage" />}>
      <AgentUsagePageContent {...props} />
    </Suspense>
  );
}

async function AgentUsagePageContent({ params, searchParams }: AgentUsagePageProps) {
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Agent">
        The agent needs a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailable>
    );
  }
  const scope = await requireProjectScope(projectId);
  const subject = {
    projectId: scope.project.id,
    organizationId: scope.organization.id,
    actor: scope.user.externalId,
  };
  if (!(await agentsEnabled(subject))) {
    if (showsTurnOnState("agents")) return <FeatureOff flag="agents" />;
    notFound();
  }

  const [read, ui] = await Promise.all([
    readAgentUsage(
      { projectId: scope.project.id, windowDays: query.window === "30" ? 30 : 7 },
      {
        getSession: async () => ({ user: scope.user }),
        findProjectScope: async () => ({
          project: scope.project,
          organization: scope.organization,
        }),
        enabled: async () => true,
        isRestricted: async () => false,
        usageView: async () => (scope.role === "admin" ? "organization" : "none"),
        usageByAgent: (organizationId, since) => agentUsageByAgent(getDb(), organizationId, since),
        checkBudget: checkAgentBudget,
        now: () => new Date(),
      },
    ),
    composition.ui?.(),
  ]);
  if (!read.ok) notFound();
  const Upsell = ui?.AgentLimitUpsell;
  const limit = read.limit;
  const upsellCap = limit.allowed ? limit.warning?.cap : limit.cap;

  return (
    <AgentUsageView
      projectId={scope.project.id}
      projectName={scope.project.name}
      sections={agentSectionLinks(scope.project.id)}
      windowDays={read.windowDays}
      limit={limit}
      usage={read.usage}
      upsell={
        Upsell && upsellCap ? (
          <Upsell cap={upsellCap} refused={!limit.allowed} organizationId={read.organizationId} />
        ) : null
      }
    />
  );
}
