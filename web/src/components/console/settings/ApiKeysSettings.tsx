import { PageBody } from "@ratel/design-system/page-header";
import { type KeyMadeWith, keysMadeWith } from "@/lib/console/connect/origin";
import { connectOriginsForKeys } from "@/lib/console/connect/queries";
import { type ApiKeySummary, toApiKeySummary } from "@/lib/platform/api-key-actions";
import { apiKeysBlockedUntil, keysBlockedMessage } from "@/lib/platform/api-key-creation";
import { apiUrl, BASE_URL } from "@/lib/platform/app-config";
import { featureEnabled } from "@/lib/platform/experimental-features";
import { listApiKeysForProject } from "@/lib/platform/projects/queries";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { ApiKeysTable } from "./ApiKeysTable";
import { ConnectAgentSection } from "./ConnectAgentSection";
import { LoadError } from "./LoadError";
import { requireProjectScope } from "./project-scope";
import { SdkQuickstart } from "./SdkQuickstart";

/**
 * Settings > API keys: the keys, then how to use one. A key list
 * that fails to load becomes a retry in its place; the quickstart still shows.
 */
export async function ApiKeysSettings({ projectId }: { projectId: string }) {
  const { project, organization } = await requireProjectScope(projectId);
  const now = new Date();
  const [keys, inSupportSession, blockedUntil, connectOn] = await Promise.all([
    loadOrFallback<ApiKeySummary[] | null>({
      operation: "settings_api_keys",
      distinctId: `project:${project.id}`,
      fallback: null,
      load: async () =>
        (await listApiKeysForProject(project.id)).map((key) => toApiKeySummary(key, now)),
    }),
    isRestrictedBySupportSession(),
    // Only the note: creating asks again, and refuses when it cannot know.
    loadOrFallback<Date | null>({
      operation: "settings_api_keys_blocked",
      distinctId: `project:${project.id}`,
      fallback: null,
      load: () => apiKeysBlockedUntil(organization.id),
    }),
    featureEnabled("agentConnect", { organizationId: organization.id, projectId: project.id }),
  ]);
  // How ratel connect made a key; a key list without it still shows.
  const madeWith = keys
    ? await loadOrFallback<Record<string, KeyMadeWith>>({
        operation: "settings_api_keys_origins",
        distinctId: `project:${project.id}`,
        fallback: {},
        load: async () =>
          Object.fromEntries(keysMadeWith(await connectOriginsForKeys(keys.map((key) => key.id)))),
      })
    : {};

  return (
    <PageBody className="*:min-w-0">
      {keys ? (
        <ApiKeysTable
          keys={keys}
          projectSlug={project.slug}
          organizationId={organization.id}
          restricted={inSupportSession}
          blockedNote={blockedUntil ? keysBlockedMessage(blockedUntil) : null}
          now={now.toISOString()}
          madeWith={madeWith}
        />
      ) : (
        <LoadError what="API keys" />
      )}
      {connectOn ? (
        <ConnectAgentSection
          projectId={project.id}
          origin={BASE_URL}
          restricted={inSupportSession || blockedUntil !== null}
        />
      ) : null}
      <SdkQuickstart endpoint={apiUrl("/traces")} serviceName={project.slug} />
    </PageBody>
  );
}
