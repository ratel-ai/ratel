"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Switch } from "@ratel/design-system/checkbox";
import { Disclosure } from "@ratel/design-system/disclosure";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { Callout } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { type FormEvent, useEffect, useId, useState, useTransition } from "react";
import { redetectCodeAgentsAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import {
  chooseImage,
  draftSettings,
  type ProfileDraft,
  profileDraftOf,
  profileOfDraft,
} from "@/lib/views/mcp-evals/forms";
import type { ServerEvalView } from "@/lib/views/mcp-evals/service";
import { SecretsEditor } from "../../sandboxes/SandboxSecrets";
import { useRefreshWhile } from "../use-refresh-while";
import { ServerNetwork } from "./ServerNetwork";
import type { ServerChange } from "./use-server-change";

/** A select cannot hold an empty value: this one stands for "none". */
const NONE = "__none__";

/** Past this, a detection that did not read the Dockerfile has ended without it. */
const READ_MS = 2 * 60_000;

type Settings = ServerEvalView["codeSettings"];

/**
 * How Ratel builds and starts the server. The five settings that differ most are open, each with
 * where its value comes from. The others are folded and have good defaults.
 */
export function ServerSettings({
  projectId,
  server,
  canEdit,
  isAdmin,
  now,
  change,
  thenBuild,
}: {
  projectId: string;
  server: ServerEvalView;
  canEdit: boolean;
  isAdmin: boolean;
  now: string;
  change: ServerChange;
  /** On the settings step: the button saves and starts the build. */
  thenBuild: boolean;
}) {
  const { profile, secrets, hosts } = server;
  const formId = useId();
  const unset = secrets.filter(({ set }) => !set).length;
  const refused = hosts.filter(({ state }) => state === "refused").length;
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      {server.dockerfileRead ? null : (
        <ReadCode projectId={projectId} repositoryId={server.repositoryId} canEdit={canEdit} />
      )}
      <ProfileForm
        // A new secret or host keeps what a person typed: the form has neither.
        key={JSON.stringify({ ...profile, secretNames: null, hosts: null })}
        server={server}
        canEdit={canEdit}
        change={change}
        thenBuild={thenBuild}
        formId={formId}
      />
      <Disclosure
        title="Secrets"
        hint={unset > 0 ? `${unset} with no value` : counted(secrets.length, "secret")}
        defaultOpen={unset > 0}
      >
        <SecretsEditor
          title="Secrets"
          description="Only these secrets reach the server in an eval. A secret of the project is never used, so production values stay out. Set test values here."
          endpoint={(name) =>
            `/api/projects/${projectId}/evals/servers/${server.serverId}/secrets/${encodeURIComponent(name)}`
          }
          rows={secrets.map(({ name, set }) => ({
            name,
            hasValue: set,
            badge: set ? null : <Badge tone="warning">No value</Badge>,
            detail: null,
          }))}
          canEdit={canEdit && isAdmin}
          removeText="The profile has no such secret after this, and the next run starts without it."
        />
      </Disclosure>
      <Disclosure
        title="Network"
        hint={refused > 0 ? `${refused} refused` : networkHint(hosts.length)}
        defaultOpen={refused > 0}
      >
        <ServerNetwork projectId={projectId} server={server} canEdit={canEdit} now={now} />
      </Disclosure>
      {change.error ? (
        <p role="alert" className="text-xs text-danger">
          {change.error}
        </p>
      ) : null}
      {canEdit ? (
        <Button
          type="submit"
          form={formId}
          variant={thenBuild ? "primary" : "secondary"}
          className="self-start"
          loading={change.pending}
        >
          {thenBuild ? "Save and build the image" : "Save settings"}
        </Button>
      ) : null}
    </div>
  );
}

/** Asks for a new read of the code, for a Dockerfile whose stages Ratel does not know yet. */
function ReadCode({
  projectId,
  repositoryId,
  canEdit,
}: {
  projectId: string;
  repositoryId: number;
  canEdit: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<"unread" | "reading" | "not_found">("unread");
  const reading = state === "reading";
  useRefreshWhile(reading);
  useEffect(() => {
    if (!reading) return;
    const timer = setTimeout(() => setState("not_found"), READ_MS);
    return () => clearTimeout(timer);
  }, [reading]);

  function read() {
    startTransition(async () => {
      const result = await redetectCodeAgentsAction(projectId, repositoryId).catch(() => ({
        ok: false as const,
        error: "Try again in a moment.",
      }));
      if (result.ok) setState("reading");
      else toast({ title: "Couldn't read the code", description: result.error, tone: "danger" });
    });
  }
  return (
    <Callout
      tone="warning"
      title="Ratel did not read this Dockerfile yet"
      action={
        canEdit ? (
          <Button size="sm" loading={pending || reading} onClick={read}>
            Read the code again
          </Button>
        ) : null
      }
    >
      {state === "not_found"
        ? "Ratel read the code again and did not reach this Dockerfile. It reads only the Dockerfiles that are nearest to the server. Set the stage, the port and the build context by hand, or choose another Dockerfile."
        : "Its stages, its port and its build context are not known. After Ratel reads the code again, they show here."}
    </Callout>
  );
}

function ProfileForm({
  server,
  canEdit,
  change: { change },
  thenBuild,
  formId,
}: {
  /** The button is after the secrets and the network, which save by themselves. */
  formId: string;
  server: ServerEvalView;
  canEdit: boolean;
  change: ServerChange;
  thenBuild: boolean;
}) {
  const { profile, dockerfiles } = server;
  const [typed, setDraft] = useState<ProfileDraft>(() => profileDraftOf(profile));
  // A secret that a person deleted after they chose it is no token.
  const draft = profile.secretNames.includes(typed.tokenSecret)
    ? typed
    : { ...typed, tokenSecret: "" };
  const [problem, setProblem] = useState<string | null>(null);
  const set = (fields: Partial<ProfileDraft>) => setDraft({ ...draft, ...fields });
  const read = draftSettings(draft, dockerfiles);
  const stages = dockerfiles.find(({ path }) => path === draft.dockerfile)?.stages ?? [];

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (thenBuild && draft.dockerfile === "") {
      setProblem("Choose the Dockerfile of the server.");
      return;
    }
    const form = profileOfDraft(draft);
    setProblem(form.ok ? null : form.error);
    if (!form.ok) return;
    if (thenBuild) {
      change("PUT", "profile", form.value, "Settings saved. The build starts.", {
        next: { method: "POST", path: "build" },
      });
    } else change("PUT", "profile", form.value, "Settings saved.");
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
  /** Where the value on screen comes from: the code while it is that value, else the person. */
  const from = (key: keyof Settings) => {
    const setting = key === "path" ? server.codeSettings.path : read[key];
    return String(draft[key]) === String(setting.value ?? "") ? setting.from : "Set by a person.";
  };
  return (
    <form id={formId} onSubmit={save} className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Dockerfile" description={from("dockerfile")}>
          {(control) => (
            <Select
              id={control.id}
              aria-label="Dockerfile"
              placeholder="Choose a Dockerfile"
              value={draft.dockerfile}
              disabled={!canEdit}
              onValueChange={(dockerfile) =>
                setDraft(chooseImage(draft, { dockerfile }, dockerfiles))
              }
              options={options(
                dockerfiles.map(({ path }) => path),
                draft.dockerfile,
              )}
            />
          )}
        </Field>
        <Field label="Stage" description={from("buildTarget")}>
          {(control) => (
            <Select
              id={control.id}
              aria-label="Stage"
              value={draft.buildTarget || NONE}
              disabled={!canEdit}
              onValueChange={(name) =>
                setDraft(
                  chooseImage(draft, { buildTarget: name === NONE ? "" : name }, dockerfiles),
                )
              }
              options={[
                { value: NONE, label: "The last stage" },
                ...options(
                  stages.flatMap(({ name }) => name ?? []),
                  draft.buildTarget,
                ),
              ]}
            />
          )}
        </Field>
        {text("buildContext", "Build context", from("buildContext"))}
        {draft.transport === "http" ? (
          <>
            {text("port", "Port", from("port"))}
            {text("path", "Path", from("path"))}
          </>
        ) : null}
        {server.profile.secretNames.length > 0 ? (
          <Field
            label="Token of the server"
            description="The secret that Ratel sends as the bearer token of each request."
          >
            {(control) => (
              <Select
                id={control.id}
                aria-label="Token of the server"
                value={draft.tokenSecret || NONE}
                disabled={!canEdit}
                onValueChange={(name) => set({ tokenSecret: name === NONE ? "" : name })}
                options={[
                  { value: NONE, label: "No token" },
                  ...server.profile.secretNames.map((name) => ({ value: name, label: name })),
                ]}
              />
            )}
          </Field>
        ) : null}
      </div>
      <Disclosure title="Advanced settings" hint="Command, variables, test data">
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Transport" description="How the server takes requests.">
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
            {text(
              "seedCommand",
              "Seed command (optional)",
              "Runs in the container before the first call, to add test data.",
            )}
            <Field
              label="Date for the agent (optional)"
              description="Set it when the test data is from a fixed time: agent tasks get it as today. Empty: the current UTC date."
            >
              {(control) => (
                <Input
                  {...control}
                  type="date"
                  max="9999-12-31"
                  value={draft.agentDate}
                  disabled={!canEdit}
                  onChange={(event) => set({ agentDate: event.target.value })}
                />
              )}
            </Field>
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
          </div>
          <div className="flex flex-col gap-1">
            <Switch
              label="Disposable data"
              checked={draft.disposableData}
              disabled={!canEdit}
              onCheckedChange={(disposableData) => set({ disposableData })}
            />
            <p className="text-xs text-fg-subtle">
              Turn it on only when all data that the server reaches in an eval can be lost. Then the
              tools that do not say readOnlyHint: true run too.
            </p>
          </div>
        </div>
      </Disclosure>
      {problem ? (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      ) : null}
    </form>
  );
}

/** The options of the code, with the present value when the code does not have it any more. */
function options(known: readonly string[], value: string) {
  const all = value === "" || known.includes(value) ? known : [value, ...known];
  return all.map((name) => ({ value: name, label: name }));
}

function counted(count: number, word: string): string {
  return count === 0 ? "None" : `${count} ${word}${count === 1 ? "" : "s"}`;
}

function networkHint(count: number): string {
  return count === 0 ? "All hosts are closed" : `${counted(count, "host")} on the list`;
}
