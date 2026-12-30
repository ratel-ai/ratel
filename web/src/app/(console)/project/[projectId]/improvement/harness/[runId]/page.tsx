import { Page } from "@ratel/design-system/page-header";
import { HarnessContent, HarnessHeader } from "../harness-parts";

export const metadata = { title: "Harness run" };

type HarnessRunPageProps = { params: Promise<{ projectId: string; runId: string }> };

/** The Harness page, open on one run. */
export default function HarnessRunPage({ params }: HarnessRunPageProps) {
  return (
    <Page>
      <HarnessHeader params={params} />
      <HarnessContent params={params} />
    </Page>
  );
}
