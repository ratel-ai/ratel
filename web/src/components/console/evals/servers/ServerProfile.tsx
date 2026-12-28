"use client";

import { Button } from "@ratel/design-system/button";
import { Switch } from "@ratel/design-system/checkbox";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Section } from "@ratel/design-system/section";
import { Select } from "@ratel/design-system/select";
import { type FormEvent, useState } from "react";
import { type ProfileDraft, profileDraftOf, profileOfDraft } from "@/lib/views/mcp-evals/forms";
import type { ServerEvalView } from "@/lib/views/mcp-evals/service";
import { useServerChange } from "./use-server-change";

/** A select cannot hold an empty value: this one stands for "no token". */
const NO_TOKEN = "__none__";

/** How the container of the server starts, and whether a tool that can write runs. */
export function ServerProfile({
  projectId,
  server,
  canEdit,
}: {
  projectId: string;
  server: ServerEvalView;
  canEdit: boolean;
}) {
  const { change, pending, error } = useServerChange(projectId, server.serverId);
  const [draft, setDraft] = useState<ProfileDraft>(() => profileDraftOf(server.profile));
  const [problem, setProblem] = useState<string | null>(null);
  const set = (fields: Partial<ProfileDraft>) => setDraft({ ...draft, ...fields });

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const read = profileOfDraft(draft);
    setProblem(read.ok ? null : read.error);
    if (read.ok) change("PUT", "profile", read.value, "Profile saved.");
  }

  const text = (
    key: "port" | "path" | "buildContext" | "seedCommand",
    label: string,
    description: string,
  ) => (
    <Field label={label} description={description}>
      {(control) => (
        <Input
          {...control}
          value={draft[key]}
          disabled={!canEdit}
          spellCheck={false}
          onChange={(event) => set({ [key]: event.target.value })}
        />
      )}
    </Field>
  );
  return (
    <Section
      title="Container"
      description="How the server starts in an eval. Each trial gets a new container."
    >
      <form onSubmit={save} className="flex max-w-3xl flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Transport">
            {(control) => (
              <Select
                id={control.id}
                aria-label="Transport"
                value={draft.transport}
                disabled={!canEdit}
                onValueChange={(transport) =>
                  set({ transport: transport === "stdio" ? "stdio" : "http" })
                }
                options={[
                  { value: "http", label: "Streamable HTTP" },
                  { value: "stdio", label: "stdio, behind a bridge" },
                ]}
              />
            )}
          </Field>
          {draft.transport === "http" ? (
            <>
              {text("port", "Port", "The server gets it as PORT too.")}
              {text("path", "Path", "The endpoint of the server.")}
            </>
          ) : null}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Command (optional)"
            description="One argument on each line. Empty: the command of the image."
          >
            {(control) => (
              <Textarea
                {...control}
                rows={3}
                className="font-mono"
                value={draft.command}
                disabled={!canEdit}
                onChange={(event) => set({ command: event.target.value })}
              />
            )}
          </Field>
          <Field
            label="Variables (optional)"
            description="NAME=value on each line. A secret goes in Secrets."
          >
            {(control) => (
              <Textarea
                {...control}
                rows={3}
                className="font-mono"
                value={draft.env}
                disabled={!canEdit}
                onChange={(event) => set({ env: event.target.value })}
              />
            )}
          </Field>
          {text(
            "seedCommand",
            "Seed command (optional)",
            "Runs in the container before the first call, to add test data.",
          )}
          {text(
            "buildContext",
            "Build context (optional)",
            "From the root of the repository. Empty: the folder of the Dockerfile.",
          )}
        </div>
        {server.profile.secretNames.length > 0 ? (
          <Field
            label="Token of the server"
            description="A secret that Ratel sends as the bearer token of each request."
            className="max-w-xs"
          >
            {(control) => (
              <Select
                id={control.id}
                aria-label="Token of the server"
                value={draft.tokenSecret || NO_TOKEN}
                disabled={!canEdit}
                onValueChange={(name) => set({ tokenSecret: name === NO_TOKEN ? "" : name })}
                options={[
                  { value: NO_TOKEN, label: "No token" },
                  ...server.profile.secretNames.map((name) => ({ value: name, label: name })),
                ]}
              />
            )}
          </Field>
        ) : null}
        <div className="flex flex-col gap-1">
          <Switch
            label="Disposable data"
            checked={draft.disposableData}
            disabled={!canEdit}
            onCheckedChange={(disposableData) => set({ disposableData })}
          />
          <p className="max-w-3xl text-xs text-fg-subtle">
            Turn it on only when all data that the server reaches in an eval can be lost. Then the
            tools that do not say readOnlyHint: true run too.
          </p>
        </div>
        {(problem ?? error) ? (
          <p role="alert" className="text-xs text-danger">
            {problem ?? error}
          </p>
        ) : null}
        {canEdit ? (
          <Button type="submit" variant="primary" className="self-start" loading={pending}>
            Save container
          </Button>
        ) : null}
      </form>
    </Section>
  );
}
