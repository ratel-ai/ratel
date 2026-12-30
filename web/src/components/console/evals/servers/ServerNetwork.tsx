"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { ConfirmDialog } from "@ratel/design-system/dialog";
import { Field, Input } from "@ratel/design-system/input";
import { Section } from "@ratel/design-system/section";
import { type FormEvent, useState } from "react";
import { formatRelativeTime } from "@/lib/synthesis/traces/v2/format";
import type { HostView } from "@/lib/views/mcp-evals/domain/hosts";
import type { ServerEvalView } from "@/lib/views/mcp-evals/service";
import { useServerChange } from "./use-server-change";

/**
 * The hosts that the server may call in an eval. All others are closed. A host that the production
 * traces show stays refused until a person permits that one host.
 */
export function ServerNetwork({
  projectId,
  server,
  canEdit,
  now,
}: {
  projectId: string;
  server: ServerEvalView;
  canEdit: boolean;
  now: string;
}) {
  const { change, pending, error } = useServerChange(projectId, server.serverId);
  const [host, setHost] = useState("");
  const [permitting, setPermitting] = useState<string | null>(null);
  const { hosts } = server.profile;
  const save = (next: string[], title: string, done?: () => void) =>
    change("PUT", "profile", { hosts: next }, title, { done });

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (host.trim()) save([...hosts, host.trim()], "Host added.", () => setHost(""));
  }

  return (
    <Section
      title="Network"
      description="The server calls nothing outside unless you add the host here, on ports 80 and 443. Ratel refuses each host that the production traces of the server show."
    >
      {server.productionHosts === null ? (
        <p className="text-xs text-warning">
          Ratel could not read the production hosts, so no run with an open host starts.
        </p>
      ) : null}
      {!server.linked ? (
        <p className="text-xs text-warning">
          This server is not linked to a server of the traces. Ratel then refuses each host that any
          trace of the project shows.
        </p>
      ) : null}
      {server.hosts.length === 0 ? (
        <p className="text-ui text-fg-subtle">All hosts are closed.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-raised">
          {server.hosts.map((one) => (
            <li key={one.host} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
              <code translate="no" className="font-mono text-ui text-fg">
                {one.host}
              </code>
              <HostBadge host={one} />
              {one.permit ? (
                <span className="text-xs text-fg-subtle">
                  permitted {formatRelativeTime(one.permit.at, now)}
                </span>
              ) : null}
              {canEdit ? (
                <span className="ml-auto flex gap-2">
                  {one.state === "refused" ? (
                    <Button size="sm" variant="ghost" onClick={() => setPermitting(one.host)}>
                      Permit
                    </Button>
                  ) : null}
                  {one.permit ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        change(
                          "PUT",
                          "hosts",
                          { host: one.host, permit: false },
                          "Permission taken back.",
                        )
                      }
                    >
                      Take back
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      save(
                        hosts.filter((name) => name !== one.host),
                        "Host removed.",
                      )
                    }
                  >
                    Remove
                  </Button>
                </span>
              ) : null}
              {hostNote(one) ? (
                <p className="basis-full text-xs text-fg-muted">{hostNote(one)}</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canEdit ? (
        <form onSubmit={add} className="flex flex-wrap items-start gap-3" aria-label="Add a host">
          <Field
            label="Host"
            className="w-full max-w-lg"
            error={error}
            description="The server can send its data and its secrets to this host, and a host on a shared network (CDN) can also serve other sites. Add only a host that you trust with this data."
          >
            {(control) => (
              <Input
                {...control}
                value={host}
                placeholder="api.sandbox.example.com"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setHost(event.target.value)}
              />
            )}
          </Field>
          <Button type="submit" className="mt-5" loading={pending} disabled={!host.trim()}>
            Add host
          </Button>
        </form>
      ) : null}
      <ConfirmDialog
        open={permitting !== null}
        onOpenChange={(open) => (open ? undefined : setPermitting(null))}
        title={`Permit ${permitting ?? "the host"}?`}
        description="Production uses this host. Each eval of this server can then read and change real data there, and the server can send its data and its secrets there. A host on a shared network (CDN) can also serve other sites, so permit only a host that you trust with this data. Ratel stores your name and the time. The permission is for this host only."
        confirmLabel="Permit host"
        pending={pending}
        onConfirm={() =>
          change("PUT", "hosts", { host: permitting, permit: true }, "Host permitted.", {
            done: () => setPermitting(null),
          })
        }
      />
    </Section>
  );
}

function HostBadge({ host: { state, permit } }: { host: HostView }) {
  switch (state) {
    case "refused":
      return <Badge tone="danger">Refused: production host</Badge>;
    case "alias":
      return <Badge tone="danger">Refused: alias of a production host</Badge>;
    case "unclear":
      return <Badge tone="danger">Refused: aliases with no end</Badge>;
    case "checking":
      return <Badge tone="neutral">Checking its aliases</Badge>;
    case "unchecked":
      return <Badge tone="neutral">Aliases not checked</Badge>;
    case "open":
      return (
        <Badge tone={permit ? "warning" : "success"}>
          {permit ? "Open: permitted production host" : "Open"}
        </Badge>
      );
  }
}

/** Under a host: why its aliases stop a run, or what is not known yet. */
function hostNote({ state, message }: HostView): string | null {
  if (state !== "unchecked") return message;
  return "Ratel got no answer about the aliases of this host. It checks them again before each run.";
}
