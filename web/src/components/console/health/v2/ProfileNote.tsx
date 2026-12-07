import { ScanSearch } from "lucide-react";
import Link from "next/link";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import { type ReadProfile, WATCH_MEANING } from "@/lib/readings/trace-signals/project-profile";
import { askCopy, detectedLine } from "@/lib/views/project-profile/copy";

/**
 * What Agent health reads this project as (RTL-410): "Detected as Agent host ·
 * No words here by design.", what that means, and where to change it. Only
 * when a profile was read; a chat with its words sent
 * needs no line. Server-safe.
 */
export function ProfileNote({
  projectId,
  profile,
}: {
  projectId: string;
  profile: ReadProfile | null | undefined;
}) {
  if (!profile) return null;
  if (profile.watch === "conversational" && profile.content === "text" && !profile.overridden)
    return null;
  const ask = askCopy(profile);
  const line = detectedLine(profile);
  // No kind (`flows`, ADR-0020): only what the step types say, and nothing to change in Settings.
  if (profile.watch === null || line === null) {
    if (!ask) return null;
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
  return (
    <div
      className="flex items-start gap-2 rounded-lg border border-line px-3 py-2 text-ui text-fg-muted"
      data-health-profile={`${profile.watch}:${profile.content}`}
    >
      <ScanSearch aria-hidden strokeWidth={1.5} className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="text-fg">{line}</span> {ask ? ask.detail : WATCH_MEANING[profile.watch]}{" "}
        <Link
          href={projectSettingsRoot(projectId)}
          className="text-fg underline underline-offset-2 hover:decoration-fg-muted"
        >
          Change
        </Link>
      </p>
    </div>
  );
}
