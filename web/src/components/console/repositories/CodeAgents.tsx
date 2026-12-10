"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Dialog, DialogContent } from "@ratel/design-system/dialog";
import { Field, Input } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { toast } from "@ratel/design-system/toast";
import { Bot, ChevronRight } from "lucide-react";
import { Fragment, useState } from "react";
import { updateCodeAgentAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import { toolCountsLabel } from "@/lib/console/repositories/page-model";
import type { CodeAgentPatch, CodeAgentView } from "@/lib/views/repositories";

const SOURCE_LABEL: Record<string, string> = {
  name: "name",
  tools: "tools",
  model: "model",
  prompt: "prompt",
  manual: "set by you",
};

/** The select value for "Ratel decides": the link is dropped and the scoring decides again. */
const AUTO = "__auto__";

/**
 * The agents of one linked repository as rows: the name, `found by scan` or `corrected`, and a
 * chevron. A row opens the correction dialog, with the details Ratel read from the code.
 */
export function CodeAgents({
  projectId,
  agents,
  agentKeys,
  restricted,
}: {
  projectId: string;
  agents: readonly CodeAgentView[];
  /** The agent keys of the project's spans, to choose a link from. */
  agentKeys: readonly string[];
  /** Inside an admin support session: nothing is changed. */
  restricted: boolean;
}) {
  const [editing, setEditing] = useState<CodeAgentView | null>(null);
  return (
    <section aria-labelledby="code-agents-title" className="rounded-lg border border-line">
      <h3
        id="code-agents-title"
        className="border-b border-line px-4 py-2.5 text-sm font-semibold text-fg"
      >
        Agents
      </h3>
      {agents.length === 0 ? (
        <p className="px-4 py-3 text-ui text-fg-muted">
          Ratel reads the default branch when you link it and on each push.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {agents.map((agent) => (
            <li key={agent.id}>
              <button
                type="button"
                disabled={restricted}
                aria-label={`Correct ${agent.name}`}
                onClick={() => setEditing(agent)}
                className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none transition-colors duration-120 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-default disabled:hover:bg-transparent"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line-strong text-fg-muted">
                  <Bot aria-hidden className="size-4" strokeWidth={1.5} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-ui font-medium text-fg">{agent.name}</span>
                  <span className="text-xs text-fg-subtle">{agentOrigin(agent)}</span>
                </span>
                {agent.status === "missing" ? <Badge tone="warning">Not found</Badge> : null}
                <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-subtle" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={editing !== null} onOpenChange={(open) => (open ? null : setEditing(null))}>
        {editing ? (
          <CorrectAgent
            key={editing.id}
            projectId={projectId}
            agent={editing}
            agentKeys={agentKeys}
            onDone={() => setEditing(null)}
          />
        ) : null}
      </Dialog>
    </section>
  );
}

/** `corrected` once a person fixed a field, else `found by scan`. */
function agentOrigin(agent: CodeAgentView): string {
  return agent.manualFields.length > 0 ? "corrected" : "found by scan";
}

/** What Ratel read: framework, model, tools, Dockerfile and the agent key with its confidence. */
function AgentFacts({ agent }: { agent: CodeAgentView }) {
  const facts: Array<[string, string]> = [
    ["Framework", `${agent.framework} · ${agent.language}`],
    ["Model", agent.model ?? "Not found in the code"],
    ["Tools", toolCountsLabel(agent.tools) ?? "None found"],
    ["Dockerfile", agent.dockerfilePath ?? "None"],
    [
      "Agent key",
      agent.link
        ? `${agent.link.agentKey} (${SOURCE_LABEL[agent.link.source] ?? agent.link.source}${
            agent.link.source === "manual"
              ? ""
              : `, ${Math.round(agent.link.confidence * 100)}% confident`
          })`
        : "Not linked yet",
    ],
    ["Found at", agent.detectedAtSha.slice(0, 7)],
  ];
  return (
    <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-lg border border-line p-3 text-ui">
      {facts.map(([label, value]) => (
        <Fragment key={label}>
          <dt className="text-fg-subtle">{label}</dt>
          <dd className="min-w-0 truncate text-fg">{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** The correction form: the fields of the agent and its agent key. Only changed fields are sent. */
function CorrectAgent({
  projectId,
  agent,
  agentKeys,
  onDone,
}: {
  projectId: string;
  agent: CodeAgentView;
  agentKeys: readonly string[];
  onDone: () => void;
}) {
  const [name, setName] = useState(agent.name);
  const [model, setModel] = useState(agent.model ?? "");
  const [framework, setFramework] = useState(agent.framework);
  const [entryPoint, setEntryPoint] = useState(agent.entryPoint);
  const [dockerfile, setDockerfile] = useState(agent.dockerfilePath ?? "");
  const [agentKey, setAgentKey] = useState(
    agent.link?.source === "manual" ? agent.link.agentKey : AUTO,
  );
  const [saving, setSaving] = useState(false);
  const keys = [...new Set([...agentKeys, ...(agent.link ? [agent.link.agentKey] : [])])].sort();

  async function save() {
    const changes: CodeAgentPatch = {};
    if (name.trim() !== agent.name) changes.name = name.trim();
    if ((model.trim() || null) !== agent.model) changes.model = model.trim() || null;
    if (framework.trim() !== agent.framework) changes.framework = framework.trim();
    if (entryPoint.trim() !== agent.entryPoint) changes.entryPoint = entryPoint.trim();
    if ((dockerfile.trim() || null) !== agent.dockerfilePath) {
      changes.dockerfilePath = dockerfile.trim() || null;
    }
    const manualKey = agent.link?.source === "manual" ? agent.link.agentKey : AUTO;
    if (agentKey !== manualKey) changes.agentKey = agentKey === AUTO ? null : agentKey;
    if (Object.keys(changes).length === 0) return onDone();
    setSaving(true);
    try {
      const result = await updateCodeAgentAction(projectId, agent.id, changes);
      if (!result.ok) {
        toast({ title: "Couldn't save the correction", description: result.error, tone: "danger" });
        return;
      }
      toast({ title: "Correction saved", description: agent.name, tone: "success" });
      onDone();
    } finally {
      setSaving(false);
    }
  }

  return (
    <DialogContent
      title={`Correct ${agent.name}`}
      description="A field you change stays when Ratel reads the code again."
      footer={
        <>
          <Button onClick={onDone}>Cancel</Button>
          <Button variant="primary" disabled={saving || !name.trim()} onClick={save}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </>
      }
    >
      <AgentFacts agent={agent} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          {(control) => (
            <Input {...control} value={name} onChange={(e) => setName(e.target.value)} />
          )}
        </Field>
        <Field label="Model">
          {(control) => (
            <Input
              {...control}
              value={model}
              placeholder="Not found in the code"
              onChange={(e) => setModel(e.target.value)}
            />
          )}
        </Field>
        <Field label="Framework">
          {(control) => (
            <Input {...control} value={framework} onChange={(e) => setFramework(e.target.value)} />
          )}
        </Field>
        <Field label="Entry point">
          {(control) => (
            <Input
              {...control}
              value={entryPoint}
              onChange={(e) => setEntryPoint(e.target.value)}
            />
          )}
        </Field>
        <Field label="Dockerfile">
          {(control) => (
            <Input
              {...control}
              value={dockerfile}
              placeholder="None"
              onChange={(e) => setDockerfile(e.target.value)}
            />
          )}
        </Field>
        <Field
          label="Agent key"
          description="The agent of its traces. Ratel decides from the name, the tools and the model."
        >
          {(control) => (
            <Select
              id={control.id}
              aria-label="Agent key"
              value={agentKey}
              onValueChange={setAgentKey}
              options={[
                { value: AUTO, label: "Ratel decides" },
                ...keys.map((key) => ({ value: key, label: key, group: "Agent keys" })),
              ]}
            />
          )}
        </Field>
      </div>
    </DialogContent>
  );
}
