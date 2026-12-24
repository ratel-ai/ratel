"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Dialog, DialogContent } from "@ratel/design-system/dialog";
import { Field } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { toast } from "@ratel/design-system/toast";
import { ChevronRight, Server } from "lucide-react";
import Link from "next/link";
import { Fragment, useState } from "react";
import { setMcpServerLinkAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import { mcpServerLinkLine, noMcpServersLine, plural } from "@/lib/console/repositories/page-model";
import type { CodeMcpServerView, McpServerLinkChoice } from "@/lib/views/repositories";
import type { DetectionStatus } from "@/lib/views/repositories/code-agents/status";

/** The select value of a choice; a server key has the prefix, so no key can be one of the others. */
const AUTO = "auto";
const NONE = "none";
const KEY = "key:";

/**
 * The MCP servers that the code of one linked repository provides, as rows: the name and the server
 * of the traces it is linked to. A row opens the dialog with what Ratel read, why it linked the
 * server (or why not), and the link to correct.
 */
export function McpServers({
  projectId,
  servers,
  serverKeys,
  evals,
  detection,
  restricted,
}: {
  projectId: string;
  servers: readonly CodeMcpServerView[];
  /** The MCP servers of the traces, to choose a link from. */
  serverKeys: readonly string[];
  /** Evals are on for the project: a server links to its evals. */
  evals: boolean;
  detection: DetectionStatus | null;
  /** Inside an admin support session: nothing is changed. */
  restricted: boolean;
}) {
  const [open, setOpen] = useState<CodeMcpServerView | null>(null);
  return (
    <section aria-labelledby="code-mcp-servers-title" className="rounded-lg border border-line">
      <h3
        id="code-mcp-servers-title"
        className="border-b border-line px-4 py-2.5 text-sm font-semibold text-fg"
      >
        MCP servers
      </h3>
      {servers.length === 0 ? (
        <p className="px-4 py-3 text-ui text-fg-muted">{noMcpServersLine(detection)}</p>
      ) : (
        <ul className="divide-y divide-line">
          {servers.map((server) => (
            <li key={server.id}>
              <button
                type="button"
                aria-label={`Open ${server.name}`}
                onClick={() => setOpen(server)}
                className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none transition-colors duration-120 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line-strong text-fg-muted">
                  <Server aria-hidden className="size-4" strokeWidth={1.5} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span translate="no" className="truncate text-ui font-medium text-fg">
                    {server.name}
                  </span>
                  <span className="truncate text-xs text-fg-subtle">{server.entryPoint}</span>
                </span>
                {server.status === "missing" ? <Badge tone="warning">Not found</Badge> : null}
                <span translate="no" className="max-w-1/2 truncate text-xs text-fg-muted">
                  {mcpServerLinkLine(server).value}
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-subtle" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={open !== null} onOpenChange={(next) => (next ? null : setOpen(null))}>
        {open ? (
          <CorrectLink
            key={open.id}
            projectId={projectId}
            server={open}
            serverKeys={serverKeys}
            evals={evals}
            restricted={restricted}
            onDone={() => setOpen(null)}
          />
        ) : null}
      </Dialog>
    </section>
  );
}

/** What Ratel read of the server, its link, and under them why Ratel linked it (or why not). */
function ServerFacts({ server }: { server: CodeMcpServerView }) {
  const link = mcpServerLinkLine(server);
  const facts: Array<[string, string]> = [
    ["Framework", `${server.framework} · ${server.language}`],
    ["Entry point", server.entryPoint],
    ["Transport", server.transports.join(", ") || "Not shown in the code"],
    ["Tools", toolsLine(server)],
    ["Dockerfile", server.dockerfilePath ?? "None"],
    ["Found at", server.detectedAtSha.slice(0, 7)],
    ["In the traces", link.value],
  ];
  return (
    <div className="rounded-lg border border-line p-3">
      <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-ui">
        {facts.map(([label, value]) => (
          <Fragment key={label}>
            <dt className="text-fg-subtle">{label}</dt>
            <dd translate="no" title={value} className="line-clamp-3 min-w-0 break-words text-fg">
              {value}
            </dd>
          </Fragment>
        ))}
      </dl>
      {link.why ? (
        <p className="mt-2 text-xs text-fg-muted" data-testid="server-link-why">
          {link.why}
        </p>
      ) : null}
    </div>
  );
}

function toolsLine({ tools, moreTools }: CodeMcpServerView): string {
  if (tools.length === 0) return "Not shown in the code";
  return `${plural(tools.length, "tool")}${moreTools ? ", and more that its files do not name" : ""}: ${tools.join(", ")}`;
}

function CorrectLink({
  projectId,
  server,
  serverKeys,
  evals,
  restricted,
  onDone,
}: {
  projectId: string;
  server: CodeMcpServerView;
  serverKeys: readonly string[];
  evals: boolean;
  restricted: boolean;
  onDone: () => void;
}) {
  const current = choiceValue(server);
  const [value, setValue] = useState(current);
  const [saving, setSaving] = useState(false);
  const keys = [
    ...new Set([...serverKeys, ...(server.link?.serverKey ? [server.link.serverKey] : [])]),
  ].sort();

  async function save() {
    if (value === current) return onDone();
    setSaving(true);
    try {
      const result = await setMcpServerLinkAction(projectId, server.id, choiceOf(value));
      if (!result.ok) {
        toast({ title: "Couldn't save the link", description: result.error, tone: "danger" });
        return;
      }
      toast({ title: "Link saved", description: server.name, tone: "success" });
      onDone();
    } finally {
      setSaving(false);
    }
  }

  return (
    <DialogContent
      title={server.name}
      description="A link you choose stays when Ratel reads the code again."
      footer={
        <>
          <Button onClick={onDone}>Cancel</Button>
          <Button variant="primary" disabled={saving || restricted} onClick={save}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </>
      }
    >
      <ServerFacts server={server} />
      {evals ? (
        <Link
          href={`/project/${projectId}/evals/servers/${server.id}`}
          className={cn(buttonVariants({ size: "sm" }), "self-start")}
        >
          Evals of this server
        </Link>
      ) : null}
      <Field
        label="Server in the traces"
        description="Ratel decides from the tools that the code names, then from the server's name."
      >
        {(control) => (
          <Select
            id={control.id}
            aria-label="Server in the traces"
            value={value}
            onValueChange={setValue}
            options={[
              { value: AUTO, label: "Ratel decides" },
              { value: NONE, label: "Not in the traces" },
              ...keys.map((key) => ({ value: `${KEY}${key}`, label: key, group: "MCP servers" })),
            ]}
          />
        )}
      </Field>
    </DialogContent>
  );
}

function choiceValue({ link }: CodeMcpServerView): string {
  if (link?.source !== "manual") return AUTO;
  return link.serverKey === null ? NONE : `${KEY}${link.serverKey}`;
}

function choiceOf(value: string): McpServerLinkChoice {
  if (value === AUTO || value === NONE) return { link: value };
  return { link: "manual", serverKey: value.slice(KEY.length) };
}
