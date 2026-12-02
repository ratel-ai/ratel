import { Badge, type Tone } from "@ratel/design-system/badge";
import { Section } from "@ratel/design-system/section";
import { formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { AlertChange } from "@/lib/views/alerts/changes";

const KIND: Record<AlertChange["kind"], string> = {
  push: "Push",
  merge: "Merged",
  deployment: "Deployment",
};

const DEPLOYMENT_TONE: Record<string, Tone> = {
  success: "success",
  failure: "danger",
  error: "danger",
};

/**
 * "Changes before this alert": the pushes, merged pull requests and deployments of the linked
 * repositories in the hour before the alert fired, newest first. The page renders it only with
 * `githubRepositories` on and an alert that fired.
 */
export function ChangesBeforeAlert({
  firedAt,
  changes,
}: {
  firedAt: string;
  changes: readonly AlertChange[];
}) {
  return (
    <Section
      title="Changes before this alert"
      description={`Pushes, merged pull requests and deployments of the linked repositories in the hour before it fired (${formatTimestamp(firedAt)}).`}
    >
      {changes.length === 0 ? (
        <p className="text-ui text-fg-muted">No change in the hour before it fired.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {changes.map((change) => (
            <li
              key={change.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-ui"
            >
              <span className="w-36 shrink-0 text-xs text-fg-subtle" title={change.occurredAt}>
                {formatTimestamp(change.occurredAt)}
              </span>
              <Badge
                tone={
                  change.kind === "deployment"
                    ? (DEPLOYMENT_TONE[change.conclusion ?? ""] ?? "neutral")
                    : "info"
                }
              >
                {change.kind === "deployment" && change.conclusion
                  ? `${KIND.deployment} ${change.conclusion}`
                  : KIND[change.kind]}
              </Badge>
              <Target change={change} />
              <span className="min-w-0 flex-1 truncate text-fg">{change.title ?? ""}</span>
              <span className="text-xs text-fg-muted">
                {[change.environment, change.branch, change.repository, change.actor]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** The pull request or the short commit, linked to GitHub when the repository is known. */
function Target({ change }: { change: AlertChange }) {
  const label =
    change.kind === "merge" && change.pullRequest !== null
      ? `#${change.pullRequest}`
      : (change.sha?.slice(0, 7) ?? "");
  if (!change.href) return <span className="font-mono text-fg">{label}</span>;
  return (
    <a
      href={change.href}
      target="_blank"
      rel="noreferrer"
      className="font-mono text-fg hover:underline"
      title={change.sha ?? undefined}
    >
      {label}
    </a>
  );
}
