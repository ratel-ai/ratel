import { Page } from "@ratel/design-system/page-header";
import { HarnessContent, HarnessHeader } from "./harness-parts";

export const metadata = { title: "Harness" };

/**
 * Improvements › Harness: the system prompt and the playbook that Ratel trained, what each one
 * gained, the proof and the text to copy. It opens the part that waits for a person. Not found
 * unless `harness` (`FF_HARNESS`) is on for the project.
 */
export default function HarnessPage({ params }: { params: Promise<{ projectId: string }> }) {
  return (
    <Page>
      <HarnessHeader params={params} />
      <HarnessContent params={params} />
    </Page>
  );
}
