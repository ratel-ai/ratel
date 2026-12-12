import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Callout } from "@ratel/design-system/states";
import type { CoreFlag } from "@/lib/contracts/feature-flags";

/** What turns on each opt-in feature of the open-source edition (D4), for its page when it is off. */
export const TURN_ON: Partial<Record<CoreFlag, { title: string; set: string; needs: string }>> = {
  agents: {
    title: "Agent",
    set: "FF_AGENTS=1",
    needs: "The agents run on Claude: set ANTHROPIC_API_KEY, or ANTHROPIC_BACKEND=bedrock.",
  },
  evals: {
    title: "Sandboxes",
    set: "FF_EVALS=1",
    needs:
      "Sandboxes and the evals on them need a VM service: RATEL_CLOUD_API_KEY (Ratel Cloud) or BOAT_API_KEY, and SANDBOX_SECRETS_KEY.",
  },
  githubRepositories: {
    title: "Repositories",
    set: "FF_GITHUB_REPOSITORIES=1",
    needs:
      "Linked repositories need a GitHub App: GITHUB_APP_ID, GITHUB_APP_SLUG, GITHUB_APP_PRIVATE_KEY, GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET and GITHUB_WEBHOOK_SECRET (docs/github-repositories.md).",
  },
};

/**
 * The page of an opt-in feature that is off on this install: what to set, in place of a 404. The
 * open-source edition only (`showsTurnOnState`).
 */
export function FeatureOff({ flag, title }: { flag: CoreFlag; title?: string }) {
  const turnOn = TURN_ON[flag];
  return (
    <Page>
      <PageHeader title={title ?? turnOn?.title ?? flag} />
      <PageBody>
        <Callout title="Off on this install">
          Set {turnOn?.set ?? flag} in the environment, then restart. {turnOn?.needs}{" "}
          docs/settings.md lists every setting.
        </Callout>
      </PageBody>
    </Page>
  );
}
