"use client";

import { Badge, StatusDot } from "@ratel/design-system/badge";
import { Disclosure } from "@ratel/design-system/disclosure";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { secretSourceOf, toolGroupsOf } from "@/lib/views/sandboxes/configuration-view";
import type { ToolMode } from "@/lib/views/sandboxes/domain/contract";
import type { SandboxDetailModel, VersionRow } from "@/lib/views/sandboxes/page-model";
import { sandboxHref } from "@/lib/views/sandboxes/paths";
import { composerKindOf } from "@/lib/views/sandboxes/playground-chat";
import type { SecretSource } from "@/lib/views/sandboxes/secret-values";
import { AddParams } from "./AddParams";

const MODES: Record<
  ToolMode,
  { label: string; meaning: string; tone: "warning" | "info" | "neutral" }
> = {
  live: { label: "Live", meaning: "Calls the real service", tone: "warning" },
  recorded: { label: "Recorded", meaning: "Answers from recorded calls", tone: "info" },
  simulated: { label: "Simulated", meaning: "Answers without calling anything", tone: "neutral" },
};

const SOURCES: Record<SecretSource, { label: string; tone: "success" | "danger" }> = {
  sandbox: { label: "Set for this sandbox", tone: "success" },
  project: { label: "From the project", tone: "success" },
  missing: { label: "Missing", tone: "danger" },
};

/**
 * The parsed `ratel.yaml` of a version in three groups: how it runs, what it takes (its input and
 * params) and what it can reach (its tools by mode, its network, its secrets and their values).
 */
export function VersionConfiguration({
  projectId,
  sandbox,
  spec,
  secrets,
  undeclared,
}: {
  projectId: string;
  sandbox: string;
  spec: VersionRow["spec"];
  secrets: SandboxDetailModel["secrets"];
  undeclared: SandboxDetailModel["undeclared"];
}) {
  return (
    <div className="flex flex-col gap-6">
      <Group title="How it runs">
        <Row label="Mode">
          <code className="font-mono text-fg">{spec.runMode}</code>
          <span className="text-fg-subtle">
            {" · "}
            {spec.runMode === "http"
              ? "The agent serves POST /ratel/run"
              : "Ratel runs the command once a run"}
          </span>
        </Row>
        <Row label="Timeout">
          {spec.timeoutSeconds ? (
            <span className="text-fg">{spec.timeoutSeconds} s</span>
          ) : (
            <span className="text-fg-subtle">Not set</span>
          )}
        </Row>
      </Group>

      <Group title="What it takes">
        <Row label="Input">
          <InputExample example={spec.inputExample} />
        </Row>
        <Row label="Params">
          {spec.params.length === 0 ? (
            <AddParams sandbox={sandbox} />
          ) : (
            <ul className="flex flex-col gap-2.5">
              {spec.params.map((param) => (
                <li key={param.name} className="flex flex-col gap-0.5">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <code className="font-mono text-fg">{param.name}</code>
                    <span className="font-mono text-xs text-fg-subtle">
                      {param.type === "enum" ? param.options.join(" | ") : param.type}
                      {param.default === null ? "" : ` · default ${String(param.default)}`}
                    </span>
                  </span>
                  {param.description ? (
                    <span className="text-xs text-fg-muted">{param.description}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Row>
      </Group>

      <Group title="What it can reach">
        <Row label="Tools">
          {spec.tools.length === 0 ? (
            <span className="text-fg-subtle">None</span>
          ) : (
            <div className="flex flex-col gap-3">
              {toolGroupsOf(spec.tools).map((group) => (
                <div key={group.mode} className="flex flex-col gap-1.5">
                  <span className="flex items-center gap-2">
                    <Badge tone={MODES[group.mode].tone}>{MODES[group.mode].label}</Badge>
                    <span className="text-xs text-fg-subtle">{MODES[group.mode].meaning}</span>
                  </span>
                  <span className="flex flex-wrap gap-1.5">
                    {group.tools.map((tool) => (
                      <Chip key={tool}>{tool}</Chip>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Row>
        <Row label="Network">
          {spec.network.length === 0 ? (
            <span className="text-fg-subtle">No outbound network</span>
          ) : (
            <span className="flex flex-wrap gap-1.5">
              {spec.network.map((domain) => (
                <Chip key={domain}>{domain}</Chip>
              ))}
            </span>
          )}
        </Row>
        <Row label="Secrets">
          <div className="flex flex-col gap-2">
            {spec.secrets.length === 0 ? <span className="text-fg-subtle">None</span> : null}
            {spec.secrets.length > 0 ? (
              <ul className="flex flex-col gap-1.5">
                {spec.secrets.map((name) => {
                  const source = secretSourceOf(name, secrets, undeclared);
                  return (
                    <li key={name} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <code className="min-w-48 font-mono text-fg">{name}</code>
                      {source ? (
                        <StatusDot tone={SOURCES[source].tone} label={SOURCES[source].label} />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            <Link
              href={sandboxHref(projectId, sandbox, "secrets")}
              className="inline-flex items-center gap-1 self-start rounded-sm text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
            >
              Manage secrets
              <ArrowUpRight aria-hidden className="size-3" />
            </Link>
          </div>
        </Row>
      </Group>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-ui font-medium text-fg">{title}</h3>
      <dl className="divide-y divide-line rounded-lg border border-line bg-raised">{children}</dl>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 px-4 py-3 text-ui sm:grid-cols-[8rem_minmax(0,1fr)]">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return (
    <code className="rounded-md border border-line bg-app px-1.5 py-0.5 font-mono text-xs text-fg">
      {children}
    </code>
  );
}

/** The input example as the composer sees it: a text field, a text, or JSON. */
function InputExample({ example }: { example: unknown }) {
  const kind = composerKindOf(example);
  const json = JSON.stringify(example, null, 2);
  const text =
    kind.kind === "field"
      ? String((example as Record<string, unknown>)[kind.field])
      : kind.kind === "text" && typeof example === "string"
        ? example
        : null;
  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs text-fg-subtle">
        {kind.kind === "field" ? (
          <>
            Sent as <code className="font-mono text-fg-muted">{kind.field}</code> · the Playground
            fills it with what you type
          </>
        ) : kind.kind === "text" ? (
          "A text · the Playground sends what you type"
        ) : (
          "JSON · the Playground edits it as JSON"
        )}
      </span>
      {text !== null ? (
        <p className="rounded-md border-l-2 border-line-strong bg-app px-3 py-2 text-fg">{text}</p>
      ) : null}
      {kind.kind === "text" ? null : (
        <Disclosure
          title={text === null ? "Example" : "Example as JSON"}
          defaultOpen={text === null}
          className="-ml-1"
        >
          <pre className="max-h-60 overflow-auto rounded-md border border-line bg-rail p-2 font-mono text-xs whitespace-pre-wrap text-fg">
            {json}
          </pre>
        </Disclosure>
      )}
    </div>
  );
}
