import { Page } from "@ratel/design-system/page-header";
import { HarnessContent, HarnessHeader } from "../../harness-parts";

export const metadata = { title: "Harness" };

type HarnessPartPageProps = { params: Promise<{ projectId: string; part: string }> };

/** The Harness page, open on the system prompt or on the playbook. */
export default function HarnessPartPage({ params }: HarnessPartPageProps) {
  return (
    <Page>
      <HarnessHeader params={params} />
      <HarnessContent params={params} />
    </Page>
  );
}
