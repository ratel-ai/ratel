import { Page, PageBody } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AgentSectionTabs } from "@/components/console/agent/AgentSectionTabs";
import { AgentSectionSkeleton } from "@/components/console/agent/AgentSkeletons";
import { AgentUsageView } from "@/components/console/agent/AgentUsage";
import { AGENT_TITLE, usageDescription } from "@/components/console/agent/agent-copy";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { readAgentUsage } from "@/lib/agents/usage/actions";
import { agentUsageByAgent } from "@/lib/agents/usage/store";
import { composition } from "@/lib/composition";
import { getDb } from "@/lib/platform/db/client";
import { checkAgentBudget } from "@/lib/platform/entitlements";
import { readAgentScope } from "../reads";

export const metadata = { title: "Agent usage" };

type AgentUsagePageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ window?: string }>;
};

/**
 * The agents' tokens and cost per agent (admins), and the limit state with the edition's upsell.
 *
 * Synchronous: the header (the title and the tabs at once, the description in a small Suspense)
 * and the usage in its own, so a click shows the header before any read.
 */
export default function AgentUsagePage({ params, searchParams }: AgentUsagePageProps) {
  return (
    <Page>
      <ConsoleHeader
        title={AGENT_TITLE}
        description={
          <Suspense fallback={<TextPlaceholder className="w-96" />}>
            {params.then(({ projectId }) => (
              <UsageDescription projectId={projectId} />
            ))}
          </Suspense>
        }
        tabs={<AgentSectionTabs section="usage" />}
      />
      <PageBody>
        <Suspense fallback={<AgentSectionSkeleton />}>
          {Promise.all([params, searchParams]).then(([{ projectId }, query]) => (
            <AgentUsageBody projectId={projectId} windowDays={query.window === "30" ? 30 : 7} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function UsageDescription({ projectId }: { projectId: string }) {
  const scope = await readAgentScope(projectId);
  return scope ? usageDescription(scope.project.name) : null;
}

async function AgentUsageBody({
  projectId,
  windowDays,
}: {
  projectId: string;
  windowDays: 7 | 30;
}) {
  const scope = await readAgentScope(projectId);
  if (!scope) {
    return (
      <DatabaseUnavailableNotice>
        The agent needs a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailableNotice>
    );
  }
  const [read, ui] = await Promise.all([
    readAgentUsage(
      { projectId: scope.project.id, windowDays },
      {
        getSession: async () => ({ user: scope.user }),
        findProjectScope: async () => ({
          project: scope.project,
          organization: scope.organization,
        }),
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
