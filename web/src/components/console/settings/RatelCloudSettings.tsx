import { Badge, type Tone } from "@ratel/design-system/badge";
import { PageBody } from "@ratel/design-system/page-header";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import type { RatelCloudSimulatedSetting } from "@/lib/views/repositories";
import type { RatelCloudConnection } from "@/lib/views/sandboxes/ratel-cloud-status";
import { RatelCloudProjectSwitch } from "./RatelCloudProjectSwitch";

/** One project of the organization, with its setting `Use Ratel Cloud for simulated sandboxes`. */
export type RatelCloudProjectRow = {
  id: string;
  name: string;
  setting: RatelCloudSimulatedSetting;
  /** Whether the reader may change it: a project admin, outside a support session. */
  canWrite: boolean;
};

const STATE: Record<RatelCloudConnection["state"], { label: string; tone: Tone }> = {
  connected: { label: "Connected", tone: "success" },
  not_configured: { label: "Not connected", tone: "neutral" },
  refused: { label: "Key refused", tone: "danger" },
  unreachable: { label: "No answer", tone: "warning" },
};

const PROVIDER: Record<RatelCloudConnection["sandboxProvider"], string> = {
  ratel: "Ratel Cloud",
  boat: "Boat",
  "local-docker": "Local Docker",
  none: "No provider",
  refused: "A refused provider",
};

/**
 * Organization settings > Ratel Cloud: the connection of this install to Ratel Cloud, its
 * services and quotas, and what leaves the install for each service. The key is a setting of the
 * server, never typed here. Ratel Cloud and Boat are equal choices. With the key, each project
 * that links repositories has its switch `Use Ratel Cloud for simulated sandboxes`, off by
 * default, with what goes to Ratel Cloud and who turned it on.
 */
export function RatelCloudSettings({
  status,
  projects = [],
  disclosure,
  title,
}: {
  status: RatelCloudConnection;
  projects?: readonly RatelCloudProjectRow[];
  /** What goes to Ratel Cloud while a project's switch is on. */
  disclosure?: string;
  /** The name of the switch. */
  title?: string;
}) {
  const state = STATE[status.state];
  return (
    <PageBody className="*:min-w-0">
      <Section title="Connection" description={`Ratel Cloud at ${status.url}.`}>
        <div className="flex flex-col gap-2 text-sm">
          <Badge tone={state.tone} className="w-fit">
            {state.label}
          </Badge>
          <p>{status.message}</p>
          <p className="text-fg-muted">
            Sandboxes of this install run on: {PROVIDER[status.sandboxProvider]}.
          </p>
        </div>
      </Section>
      <Section
        title="Services"
        description="Data leaves this install only for a service that it uses, and only with the key set."
      >
        <ul className="flex flex-col gap-3 text-sm">
          {status.services.map((service) => (
            <li key={service.key} className="flex flex-col gap-1">
              <span className="flex items-center gap-2 font-medium">
                {service.title}
                {service.on === null ? null : (
                  <Badge tone={service.on ? "success" : "neutral"}>
                    {service.on ? "On" : "Off"}
                  </Badge>
                )}
              </span>
              <span className="text-fg-muted">What leaves the install: {service.disclosure}</span>
            </li>
          ))}
        </ul>
      </Section>
      {status.state !== "not_configured" && projects.length > 0 ? (
        <Section title={title ?? "Simulated sandboxes"} description={disclosure}>
          <ul className="flex flex-col gap-3 text-sm">
            {projects.map((project) => (
              <li key={project.id} className="flex flex-col gap-1">
                <RatelCloudProjectSwitch
                  projectId={project.id}
                  projectName={project.name}
                  on={project.setting.on}
                  canWrite={project.canWrite}
                />
                {project.setting.turnedOnBy && project.setting.turnedOnAt ? (
                  <span className="text-fg-muted">
                    {`${project.setting.on ? "Turned on" : "Last turned on"} by ${project.setting.turnedOnBy} at ${project.setting.turnedOnAt}.`}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {status.quotas.length > 0 ? (
        <Section
          title="Quotas"
          description="The quotas of the Ratel Cloud organization of the key."
        >
          <ul className="flex flex-col gap-1 text-sm">
            {status.quotas.map((quota) => (
              <li key={quota.name}>
                <code className="font-mono text-xs font-medium">{quota.name}</code>
                {`: ${quota.used} of ${quota.max} used`}
                {quota.resetsAt ? `, resets at ${quota.resetsAt}` : ""}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      <Section
        title="Ways to run sandboxes"
        description="Set one of these on the server. They are equal choices."
      >
        <Callout tone="info" title="A setting of the server">
          <ul className="flex flex-col gap-1">
            {status.choices.map((choice) => (
              <li key={choice.setting}>
                <code className="font-mono text-xs font-medium">{choice.setting}</code>
                {` (${choice.title}): ${choice.text}`}
              </li>
            ))}
          </ul>
        </Callout>
      </Section>
    </PageBody>
  );
}
