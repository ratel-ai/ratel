"use client";

import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Pending } from "@ratel/design-system/pending";
import { DIM_FOR_REGION, PENDING_REGION } from "@ratel/design-system/pending-reach";
import { Section } from "@ratel/design-system/section";
import { TabNav } from "@ratel/design-system/tabs";
import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useTransition } from "react";
import { PullRequestChecks } from "@/components/console/repositories/PullRequestChecks";
import { SandboxBuilds } from "@/components/console/repositories/SandboxBuilds";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { PullRequestCheckView, SimulatedAgentView } from "@/lib/views/repositories";
import type { SandboxDetailModel } from "@/lib/views/sandboxes/page-model";
import { type SandboxSection, sandboxesHref, sandboxHref } from "@/lib/views/sandboxes/paths";
import type { PlaygroundPreset } from "@/lib/views/sandboxes/run-form";
import { SANDBOX_SECTIONS } from "./SandboxesSkeletons";
import { SandboxPlayground } from "./SandboxPlayground";
import { SandboxSecrets } from "./SandboxSecrets";
import { SandboxVersions } from "./SandboxVersions";
import { ProblemsCallout } from "./sandbox-status";
import { VersionConfiguration } from "./VersionConfiguration";
import { VersionPicker } from "./VersionPicker";
import { VersionSourceProvider } from "./version-source";

const REFRESH_MS = 3_000;

export type SandboxGitHub = {
  repositories: ReadonlyArray<{ repositoryId: number; fullName: string }>;
  checks: readonly PullRequestCheckView[];
  /** The simulated code agent whose builds make this sandbox, if any. */
  build: SimulatedAgentView | null;
  restricted: boolean;
};
const SECTIONS = SANDBOX_SECTIONS;

/** One sandbox: its name, its sections as tabs, and the section of this address. */
export function SandboxView({
  model,
  section,
  configurationVersionId = null,
  preset = null,
  canSaveCases = false,
  github = null,
  now,
}: {
  model: SandboxDetailModel;
  section: SandboxSection;
  /** The version that Configuration shows. Null: the newest. */
  configurationVersionId?: string | null;
  /** The version and the params that the Playground starts with. Null: the newest, its defaults. */
  preset?: PlaygroundPreset | null;
  /** Whether a run can be saved as an eval case: evals on and a write allowed. */
  canSaveCases?: boolean;
  /**
   * The pull request checks of this sandbox's versions and, for a simulated agent, its build.
   * Null hides the `Pull requests` tab.
   */
  github?: SandboxGitHub | null;
  /** ISO time the page was rendered, so relative times agree on server and client. */
  now: string;
}) {
  const router = useRouter();
  const building = model.versions.some(
    (version) =>
      version.status === "preparing" || (version.status === "uploaded" && version.reason === null),
  );
  useEffect(() => {
    if (!building) return;
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [building, router]);

  return (
    <VersionSourceProvider on={model.versionSource}>
      <Page>
        <PageHeader
          title={model.name}
          crumbs={[{ label: "Sandboxes", href: sandboxesHref(model.projectId) }]}
          tabs={
            <TabNav
              label="Sandbox sections"
              tabs={SECTIONS.filter(({ section: tab }) => github || tab !== "pull-requests").map(
                ({ section: tab, label }) => ({
                  href: sandboxHref(model.projectId, model.name, tab),
                  label,
                  exact: tab === "playground",
                }),
              )}
            />
          }
        />
        <PageBody wide>
          <ProblemsCallout model={model} />
          {section === "playground" ? (
            <SandboxPlayground
              projectId={model.projectId}
              versions={model.versions}
              runs={model.runs}
              preset={preset}
              canSaveCases={canSaveCases}
              configured={model.configured}
              now={now}
            />
          ) : null}
          {section === "pull-requests" && github ? (
            <PullRequestChecks repositories={github.repositories} checks={github.checks} />
          ) : null}
          {section === "versions" && github?.build ? (
            <SandboxBuilds
              projectId={model.projectId}
              agents={[github.build]}
              restricted={github.restricted}
            />
          ) : null}
          {section === "versions" ? (
            <SandboxVersions projectId={model.projectId} versions={model.versions} now={now} />
          ) : null}
          {section === "secrets" ? <SandboxSecrets model={model} now={now} /> : null}
          {section === "configuration" ? (
            <Configuration model={model} versionId={configurationVersionId} now={now} />
          ) : null}
        </PageBody>
      </Page>
    </VersionSourceProvider>
  );
}

/** The parsed `ratel.yaml` of one version, the newest when none is chosen. */
function Configuration({
  model,
  versionId,
  now,
}: {
  model: SandboxDetailModel;
  versionId: string | null;
  now: string;
}) {
  const router = useRouter();
  // The version picked shows at once, from the versions already here; it dims until its page lands.
  const [pending, startTransition] = useTransition();
  const [chosen, choose] = useOptimistic(versionId);
  const version = model.versions.find((row) => row.id === chosen) ?? model.versions[0];
  if (!version) return null;
  const href = sandboxHref(model.projectId, model.name, "configuration");
  return (
    <Section
      className={PENDING_REGION}
      title="Configuration"
      description={
        <>
          The <code className="font-mono">ratel.yaml</code> of version{" "}
          <span className="font-mono">{version.id.slice(0, 8)}</span>, pushed{" "}
          <span title={version.createdAt}>{formatRelativeTime(version.createdAt, now)}</span>.
        </>
      }
      actions={
        <VersionPicker
          versions={model.versions}
          version={version}
          now={now}
          onChoose={(id) =>
            startTransition(() => {
              choose(id);
              router.push(`${href}?version=${id}`);
            })
          }
        />
      }
    >
      <Pending when={pending} reach="region" />
      <div className={DIM_FOR_REGION}>
        <VersionConfiguration
          projectId={model.projectId}
          sandbox={model.name}
          spec={version.spec}
          secrets={model.secrets}
          undeclared={model.undeclared}
        />
      </div>
    </Section>
  );
}
