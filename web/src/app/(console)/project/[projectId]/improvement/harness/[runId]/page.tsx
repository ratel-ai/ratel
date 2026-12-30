import { harnessScreen } from "../harness-parts";

export const metadata = { title: "Harness run" };

type HarnessRunPageProps = { params: Promise<{ projectId: string; runId: string }> };

/** The Harness page, open on one run. */
export default function HarnessRunPage({ params }: HarnessRunPageProps) {
  return harnessScreen(params);
}
