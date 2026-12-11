import { ScanSearch } from "lucide-react";
import type { ReadProfile } from "@/lib/readings/trace-signals/project-profile";
import { askCopy } from "@/lib/views/project-profile/copy";

/**
 * What the traces hold, where it changes what Agent health can read (ADR-0020): "No message in
 * these traces" for steps without a model call, or that content capture looks off. Nothing when
 * the words are there or nothing is read yet. No project kind, and nothing to set. Server-safe.
 */
export function ProfileNote({
  profile,
}: {
  projectId?: string;
  profile: ReadProfile | null | undefined;
}) {
  const ask = profile ? askCopy(profile) : null;
  if (!profile || !ask) return null;
  return (
    <div
      className="flex items-start gap-2 rounded-lg border border-line px-3 py-2 text-ui text-fg-muted"
      data-health-profile={`steps:${profile.content}`}
    >
      <ScanSearch aria-hidden strokeWidth={1.5} className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="text-fg">{ask.title}.</span> {ask.detail}
      </p>
    </div>
  );
}
