import type { Tone } from "@ratel/design-system/badge";
import { Callout } from "@ratel/design-system/states";
import type { SandboxListModel, VersionRow } from "@/lib/views/sandboxes/page-model";
import { SANDBOX_PROVIDER_CHOICES } from "@/lib/views/sandboxes/provider-choices";

export const VERSION_STATUS: Record<VersionRow["status"], { label: string; tone: Tone }> = {
  uploading: { label: "Uploading", tone: "neutral" },
  uploaded: { label: "Waiting", tone: "neutral" },
  preparing: { label: "Preparing", tone: "info" },
  ready: { label: "Ready", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  retired: { label: "Retired", tone: "neutral" },
};

/**
 * Each setting of the server that is missing or wrong, by its name. With no provider, also the
 * ways to run sandboxes, as equal choices. Nothing when all is set.
 */
export function ProblemsCallout({
  model,
}: {
  model: Pick<SandboxListModel, "problems" | "configured">;
}) {
  if (model.problems.length === 0) return null;
  return (
    <Callout
      tone="warning"
      title={
        model.configured ? "A setting of this server is missing" : "Sandboxes are not configured"
      }
    >
      <ul className="flex flex-col gap-1">
        {model.problems.map((problem) => (
          <li key={problem.setting}>
            <code className="font-mono text-xs font-medium">{problem.setting}</code>
            {": "}
            {problem.message}
          </li>
        ))}
      </ul>
      {model.configured ? null : (
        <div className="mt-3 flex flex-col gap-1">
          <p>Set one of these on the server:</p>
          <ul className="flex flex-col gap-1">
            {SANDBOX_PROVIDER_CHOICES.map((choice) => (
              <li key={choice.setting}>
                <code className="font-mono text-xs font-medium">{choice.setting}</code>
                {` (${choice.title}): ${choice.text}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Callout>
  );
}
