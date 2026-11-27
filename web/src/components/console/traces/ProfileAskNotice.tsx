"use client";

import { Callout } from "@ratel/design-system/states";
import type { ReactNode } from "react";
import type { ProjectProfile } from "@/lib/readings/trace-signals/project-profile";
import { askCopy } from "@/lib/views/project-profile/copy";

export const CONTENT_CAPTURE_DOCS = "https://docs.ratel.sh/observability#content-capture";

/** The "How to turn it on" link every content-capture callout carries. */
export function CaptureDocsLink() {
  return (
    <a
      href={CONTENT_CAPTURE_DOCS}
      target="_blank"
      rel="noreferrer"
      className="text-ui font-medium text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg-subtle"
    >
      How to turn it on
    </a>
  );
}

/**
 * Where a run's missing message is explained, by what the project is
 * (RTL-410). Without a profile (the flag off), or for a chat that sends its
 * words, `fallback` is what the surface always said. A chat with its words
 * turned off keeps that too: it is true there. A partly captured chat says so,
 * and an agent host, tool server, search gateway or pipeline says where the
 * ask lives, with no "turn it on" link: there was never a message to capture.
 */
export function ProfileAskNotice({
  profile,
  fallback,
}: {
  profile: Pick<ProjectProfile, "watch" | "content"> | null | undefined;
  fallback: ReactNode;
}) {
  const copy = askCopy(profile ?? null);
  if (!copy || profile?.content === "structure_only") return <>{fallback}</>;
  if (copy.absence === "turned_off") {
    return (
      <Callout title={copy.title} action={<CaptureDocsLink />}>
        {copy.detail}
      </Callout>
    );
  }
  return (
    <div data-ask-elsewhere>
      <Callout title={copy.title}>{copy.detail}</Callout>
    </div>
  );
}
