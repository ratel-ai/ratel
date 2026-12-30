import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Callout } from "@ratel/design-system/states";
import type { CoreFlag } from "@/lib/contracts/feature-flags";

/** What turns on each opt-in feature of the open-source edition (D4), for its page when it is off. */
export const TURN_ON: Partial<Record<CoreFlag, { title: string; set: string; needs: string }>> = {
  evals: {
    title: "Sandboxes",
    set: "FF_EVALS=1",
    needs:
      "Sandboxes and the evals on them need a VM service: RATEL_CLOUD_API_KEY (Ratel Cloud) or BOAT_API_KEY, and SANDBOX_SECRETS_KEY.",
  },
};

/**
 * The page of an opt-in feature that is off on this install: what to set, in place of a 404. The
 * open-source edition only (`showsTurnOnState`).
 */
export function FeatureOff({ flag, title }: { flag: CoreFlag; title?: string }) {
  return (
    <Page>
      <PageHeader title={title ?? TURN_ON[flag]?.title ?? flag} />
      <PageBody>
        <FeatureOffNotice flag={flag} />
      </PageBody>
    </Page>
  );
}

/** The same notice in a body whose page already draws its header. */
export function FeatureOffNotice({ flag }: { flag: CoreFlag }) {
  const turnOn = TURN_ON[flag];
  return (
    <Callout title="Off on this install">
      Set {turnOn?.set ?? flag} in the environment, then restart. {turnOn?.needs} docs/settings.md
      lists every setting.
    </Callout>
  );
}
