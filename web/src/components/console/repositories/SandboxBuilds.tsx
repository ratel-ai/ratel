"use client";

import { Badge, type Tone } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { Section } from "@ratel/design-system/section";
import { EmptyState } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { Boxes, ExternalLink, Hammer } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { buildAgainAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import type { SandboxBuildView, SimulatedAgentView } from "@/lib/views/repositories";
import { playgroundHref } from "@/lib/views/sandboxes/paths";

const STATE: Record<SandboxBuildView["state"], { label: string; tone: Tone }> = {
  waiting_for_traces: { label: "Waiting for traces", tone: "neutral" },
  queued: { label: "Queued", tone: "info" },
  building: { label: "Building", tone: "info" },
  ready: { label: "Ready", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
};

const PHASE: Record<string, string> = {
  builder: "the builder works on the code",
  image: "the version prepares",
  replay: "real traces replay",
};

const SOURCE: Record<string, { label: string; tone: Tone }> = {
  recorded: { label: "recorded", tone: "success" },
  code: { label: "code", tone: "info" },
  generated: { label: "generated", tone: "neutral" },
};

/**
 * The simulated sandboxes of the code agents on the `simulated` path: per agent its folder, the
 * newest build with its state and why, the spend, the faithfulness, the builder's log, the tools
 * with their source, and `Build again` and `Open sandbox`.
 */
export function SandboxBuilds({
  projectId,
  agents,
  restricted,
}: {
  projectId: string;
  agents: readonly SimulatedAgentView[];
  /** Inside an admin support session: nothing is changed. */
  restricted: boolean;
}) {
  const [starting, setStarting] = useState<string | null>(null);
  const [log, setLog] = useState<string | null>(null);

  async function buildAgain(agent: SimulatedAgentView) {
    setStarting(agent.codeAgentId);
    try {
      const result = await buildAgainAction(projectId, agent.codeAgentId);
      toast(
        result.ok
          ? {
              title: "Build started",
              description: `Ratel builds ${agent.name} again.`,
              tone: "success",
            }
          : { title: "Couldn't start the build", description: result.error, tone: "danger" },
      );
    } finally {
      setStarting(null);
    }
  }

  const columns: readonly Column<SimulatedAgentView>[] = [
    {
      id: "agent",
      header: "Agent",
      cell: (row) => (
        <div className="flex min-w-0 flex-col">
          <span className="font-medium text-fg">{row.name}</span>
          <span className="truncate font-mono text-xs text-fg-muted">{row.folder || "(root)"}</span>
        </div>
      ),
    },
    {
      id: "build",
      header: "Build",
      cell: (row) => <BuildState build={row.latest} />,
    },
    {
      id: "spend",
      header: "Spend",
      cell: (row) => (row.latest ? `$${row.latest.spendUsd.toFixed(2)}` : "—"),
    },
    {
      id: "faithfulness",
      header: "Faithfulness",
      cell: (row) =>
        row.active?.faithfulness != null ? `${Math.round(row.active.faithfulness * 100)}%` : "—",
    },
    {
      id: "tools",
      header: "Simulated tools",
      cell: (row) =>
        row.tools.length === 0 ? (
          <span className="text-fg-muted">—</span>
        ) : (
          <ul className="flex flex-col gap-1">
            {row.tools.map((tool) => (
              <li key={tool.name} className="flex items-center gap-1.5">
                <span className="font-mono text-xs">{tool.name}</span>
                <Badge tone={SOURCE[tool.source]?.tone ?? "neutral"}>
                  {SOURCE[tool.source]?.label ?? tool.source}
                </Badge>
              </li>
            ))}
          </ul>
        ),
    },
    {
      id: "actions",
      header: "",
      cell: (row) => (
        <div className="flex items-center justify-end gap-2">
          {row.latest?.log ? (
            <Button
              size="sm"
              aria-expanded={log !== null}
              onClick={() => setLog(log === null ? (row.latest?.log ?? null) : null)}
            >
              {log === null ? "Show log" : "Hide log"}
            </Button>
          ) : null}
          <Button
            size="sm"
            disabled={restricted || starting !== null}
            onClick={() => buildAgain(row)}
          >
            <Hammer aria-hidden />
            {starting === row.codeAgentId ? "Starting…" : "Build again"}
          </Button>
          {row.active ? (
            <Link
              className="inline-flex items-center gap-1 text-sm text-accent hover:underline"
              href={playgroundHref(projectId, row.active.sandboxName, {
                versionId: row.active.versionId,
                params: {},
              })}
            >
              Open sandbox <ExternalLink className="size-3.5" aria-hidden />
            </Link>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <Section
      title="Build"
      description="Ratel builds this simulated sandbox again when the code changes."
    >
      <DataTable
        caption="Simulated sandboxes"
        columns={columns}
        rows={agents}
        rowKey={(row) => row.codeAgentId}
        empty={
          <EmptyState
            icon={Boxes}
            title="No agent on the simulated path"
            description="Set an agent's sandbox to simulated in Code agents, and Ratel builds its sandbox."
          />
        }
      />
      {log !== null ? (
        <pre className="mt-3 max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-app p-3 font-mono text-xs text-fg-muted">
          {log}
        </pre>
      ) : null}
    </Section>
  );
}

function BuildState({ build }: { build: SandboxBuildView | null }) {
  if (!build) return <span className="text-fg-muted">No build yet</span>;
  const state = STATE[build.state];
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="flex items-center gap-1.5">
        <Badge tone={state.tone} className="w-fit whitespace-nowrap">
          {state.label}
        </Badge>
        <span className="font-mono text-xs text-fg-muted">{build.commitSha.slice(0, 7)}</span>
        {build.pullRequest ? (
          <span className="text-xs text-fg-muted">PR #{build.pullRequest}</span>
        ) : null}
      </span>
      {build.state === "building" && build.phase ? (
        <span className="text-xs text-fg-muted">Now: {PHASE[build.phase] ?? build.phase}.</span>
      ) : null}
      {build.reasonText ? <span className="text-xs text-fg-muted">{build.reasonText}</span> : null}
    </div>
  );
}
