"use client";

import { Button } from "@ratel/design-system/button";
import { Field, Input } from "@ratel/design-system/input";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Section } from "@ratel/design-system/section";
import { Select } from "@ratel/design-system/select";
import { Callout } from "@ratel/design-system/states";
import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";
import {
  approveDeviceAction,
  createProjectAndApproveDeviceAction,
  denyDeviceAction,
} from "@/app/(console)/connect/actions";
import type { PendingDeviceView } from "@/lib/console/connect/console";
import { CONNECT_PAGE_DESCRIPTION, CONNECT_PAGE_TITLE } from "./copy";

type ProjectOption = { id: string; name: string; group?: string; sample?: boolean };

type Outcome = { decision: "approved"; projectName: string } | { decision: "denied" };

/** The project choice that makes a new project instead. */
const NEW_PROJECT = "new";

const STAMP = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/**
 * The device flow's approval: the code the terminal shows, what asked for it, the project its key
 * is for (an existing one, or a new one named here), then Approve or Deny. Deciding is once; the
 * device's next poll gets the key or the refusal.
 */
export function ConnectDevicePanel({
  code,
  device,
  projects,
  initialProjectId,
  suggestedName = "",
  organizations = [],
}: {
  code: string;
  device: PendingDeviceView | null;
  projects: readonly ProjectOption[];
  initialProjectId: string | null;
  /** The new project's name the CLI suggests (its folder). */
  suggestedName?: string;
  /** The organizations a new project can go to. */
  organizations?: readonly { id: string; name: string }[];
}) {
  const router = useRouter();
  const [typed, setTyped] = useState(code);
  // With no project of their own (none, or the sample only), a person names a new one.
  const ownProject = projects.find((project) => !project.sample);
  const [projectId, setProjectId] = useState(
    projects.find((project) => project.id === initialProjectId)?.id ??
      (ownProject ? ownProject.id : organizations.length > 0 ? NEW_PROJECT : projects[0]?.id) ??
      "",
  );
  const [name, setName] = useState(suggestedName);
  const [organizationId, setOrganizationId] = useState(organizations[0]?.id ?? "");
  const creating = projectId === NEW_PROJECT;
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [pending, startTransition] = useTransition();

  function lookUp(event: FormEvent) {
    event.preventDefault();
    const next = typed.trim();
    if (next) router.push(`/connect?code=${encodeURIComponent(next)}`);
  }

  function decide(decision: "approve" | "deny") {
    if (!device) return;
    setError(null);
    startTransition(async () => {
      const result =
        decision === "deny"
          ? await denyDeviceAction({ userCode: device.userCode })
          : creating
            ? await createProjectAndApproveDeviceAction({
                userCode: device.userCode,
                name,
                organizationId,
              })
            : await approveDeviceAction({ userCode: device.userCode, projectId });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOutcome(
        result.decision === "approved"
          ? { decision: "approved", projectName: result.projectName ?? "the project" }
          : { decision: "denied" },
      );
    });
  }

  return (
    <Page>
      <PageHeader title={CONNECT_PAGE_TITLE} description={CONNECT_PAGE_DESCRIPTION} />
      <PageBody>
        {outcome ? (
          <Callout
            tone={outcome.decision === "approved" ? "success" : "info"}
            title={outcome.decision === "approved" ? "Device approved" : "Device denied"}
          >
            {outcome.decision === "approved"
              ? `Go back to your terminal: ratel connect writes the ingest key for ${outcome.projectName} to .env.`
              : "The device gets no key. You can close this page."}
          </Callout>
        ) : device ? (
          <Section
            title="Check the code"
            description="Approve only if your terminal shows the same code."
          >
            <p translate="no" className="font-mono text-3xl font-semibold tracking-[0.2em] text-fg">
              {device.userCode}
            </p>
            <dl className="grid max-w-md grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
              <dt className="text-fg-muted">Machine</dt>
              <dd className="font-mono">{device.host ?? "not given"}</dd>
              <dt className="text-fg-muted">Client</dt>
              <dd className="font-mono">{device.client ?? "not given"}</dd>
              <dt className="text-fg-muted">From</dt>
              <dd className="font-mono">{device.requestedFrom ?? "unknown"}</dd>
              <dt className="text-fg-muted">Asked at</dt>
              <dd className="tabular-nums">{STAMP.format(new Date(device.requestedAt))}</dd>
            </dl>
            {projects.length > 0 || organizations.length > 0 ? (
              <Field label="Project" description="The device gets an ingest-only key for it.">
                {(control) => (
                  <Select
                    id={control.id}
                    options={[
                      ...projects.map((project) => ({
                        value: project.id,
                        label: project.name,
                        group: project.group,
                        detail: project.sample ? "sample" : undefined,
                      })),
                      ...(organizations.length > 0
                        ? [{ value: NEW_PROJECT, label: "New project" }]
                        : []),
                    ]}
                    value={projectId}
                    onValueChange={setProjectId}
                    disabled={pending}
                    className="w-full max-w-md"
                  />
                )}
              </Field>
            ) : (
              <Callout tone="info">Create a project first: the key belongs to one.</Callout>
            )}
            {creating ? (
              <>
                <Field label="Name" className="max-w-md">
                  {(control) => (
                    <Input
                      {...control}
                      name="project-name"
                      value={name}
                      placeholder="Support agent"
                      autoComplete="off"
                      data-1p-ignore
                      data-lpignore="true"
                      spellCheck={false}
                      maxLength={60}
                      disabled={pending}
                      onChange={(event) => setName(event.currentTarget.value)}
                    />
                  )}
                </Field>
                {organizations.length > 1 ? (
                  <Field label="Workspace">
                    {(control) => (
                      <Select
                        id={control.id}
                        options={organizations.map((organization) => ({
                          value: organization.id,
                          label: organization.name,
                        }))}
                        value={organizationId}
                        onValueChange={setOrganizationId}
                        disabled={pending}
                        className="w-full max-w-md"
                      />
                    )}
                  </Field>
                ) : null}
              </>
            ) : null}
            {error ? <Callout tone="danger">{error}</Callout> : null}
            <div className="flex gap-2">
              <Button
                variant="primary"
                onClick={() => decide("approve")}
                disabled={pending || !projectId || (creating && name.trim().length < 2)}
              >
                {creating ? "Create and approve" : "Approve"}
              </Button>
              <Button variant="secondary" onClick={() => decide("deny")} disabled={pending}>
                Deny
              </Button>
            </div>
          </Section>
        ) : (
          <Section
            title="Enter the code"
            description="Your terminal shows it after ratel connect, like WDJB-MJHT."
          >
            {code ? (
              <Callout tone="warning">
                No device is waiting for {code}. It may have expired, or been decided already: run
                ratel connect again.
              </Callout>
            ) : null}
            <form onSubmit={lookUp} className="flex max-w-md items-end gap-2">
              <Field label="Code" className="flex-1">
                {(control) => (
                  <Input
                    {...control}
                    name="code"
                    value={typed}
                    placeholder="WDJB-MJHT"
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono uppercase"
                    onChange={(event) => setTyped(event.currentTarget.value)}
                  />
                )}
              </Field>
              <Button type="submit" variant="primary">
                Continue
              </Button>
            </form>
          </Section>
        )}
      </PageBody>
    </Page>
  );
}
