"use client";

import { Button } from "@ratel/design-system/button";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { Callout } from "@ratel/design-system/states";
import { type FormEvent, useState } from "react";
import {
  createModelInput,
  editModelInput,
  type ModelSettings,
} from "@/lib/catalog/agent-config/domain";
import type { ModelRecord } from "@/lib/catalog/agent-config/serialize";
import { fmtCompact } from "@/lib/console/catalog/format";
import type { SeenModelOption } from "@/lib/views/agent-config/load";
import { guessProvider, PROVIDERS } from "@/lib/views/agent-config/providers";
import { fieldErrors, required, STATUS_OPTIONS } from "./form";

const SHARED = ["temperature", "topP", "maxOutputTokens"] as const;
type Shared = (typeof SHARED)[number];

/** The shared settings as the number fields hold them, and every other one as JSON text. */
function split(settings: ModelSettings): { shared: Record<Shared, string>; other: string } {
  const shared = { temperature: "", topP: "", maxOutputTokens: "" };
  const other: ModelSettings = {};
  for (const [key, value] of Object.entries(settings)) {
    if ((SHARED as readonly string[]).includes(key)) shared[key as Shared] = String(value);
    else other[key] = value;
  }
  return { shared, other: Object.keys(other).length > 0 ? JSON.stringify(other, null, 2) : "" };
}

/** The settings back from the fields; a field left empty is no setting. */
function join(
  shared: Record<Shared, string>,
  other: string,
): { settings: ModelSettings } | { error: string } {
  let extra: unknown = {};
  if (other.trim() !== "") {
    try {
      extra = JSON.parse(other);
    } catch {
      return {
        error: 'Other settings must be a JSON object, such as {"reasoningEffort": "high"}.',
      };
    }
    if (typeof extra !== "object" || extra === null || Array.isArray(extra)) {
      return { error: "Other settings must be a JSON object." };
    }
  }
  const settings: ModelSettings = { ...(extra as ModelSettings) };
  for (const key of SHARED) {
    const value = shared[key].trim();
    if (value !== "") settings[key] = Number(value);
  }
  return { settings };
}

function sameSettings(a: ModelSettings, b: ModelSettings): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => a[key] === b[key]);
}

/**
 * Create or edit a model setting: a provider, the model id as the provider names it, and the
 * settings the call takes. The models the project's traces used are one click away, with their
 * price, so the choice is made with its cost in view. Never a key.
 */
export function ModelEditor({
  model,
  seen,
  pending,
  notice,
  serverErrors,
  onCancel,
  onSubmit,
}: {
  model?: ModelRecord;
  seen: readonly SeenModelOption[];
  pending: boolean;
  notice?: string | null;
  serverErrors?: Record<string, string>;
  onCancel: () => void;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const initial = split(model?.settings ?? {});
  const [name, setName] = useState(model?.name ?? "");
  const [description, setDescription] = useState(model?.description ?? "");
  const [provider, setProvider] = useState(model?.provider ?? "anthropic");
  const [modelId, setModelId] = useState(model?.model ?? "");
  const [shared, setShared] = useState(initial.shared);
  const [other, setOther] = useState(initial.other);
  const [status, setStatus] = useState<"draft" | "published">("draft");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const shownErrors = { ...serverErrors, ...errors };
  const providerOptions = PROVIDERS.some((option) => option.value === provider)
    ? PROVIDERS
    : [...PROVIDERS, { value: provider, label: provider }];

  function pick(option: SeenModelOption) {
    setModelId(option.model);
    const guessed = guessProvider(option.model);
    if (guessed) setProvider(guessed);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const joined = join(shared, other);
    if ("error" in joined) return setErrors({ settings: joined.error });
    if (model) {
      const changes = Object.fromEntries(
        Object.entries({ name, description, provider, model: modelId }).filter(
          ([key, value]) => value !== model[key as "name"],
        ),
      );
      const body = {
        expectedVersion: model.version,
        ...changes,
        ...(sameSettings(joined.settings, model.settings) ? {} : { settings: joined.settings }),
      };
      if (Object.keys(body).length === 1) return setErrors({ "": "No changes to save." });
      const parsed = editModelInput.safeParse(body);
      if (!parsed.success) return setErrors(fieldErrors(parsed.error.issues));
      setErrors({});
      onSubmit(body);
      return;
    }
    const body = {
      name,
      description,
      provider,
      model: modelId,
      settings: joined.settings,
      status,
    };
    const parsed = createModelInput.safeParse(body);
    if (!parsed.success) return setErrors(fieldErrors(parsed.error.issues));
    setErrors({});
    onSubmit(body);
  }

  const numberField = (key: Shared, label: string, hint: string, step: string) => (
    <Field label={label} description={hint}>
      {(control) => (
        <Input
          {...control}
          type="number"
          inputMode="decimal"
          step={step}
          value={shared[key]}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setShared((current) => ({ ...current, [key]: value }));
          }}
          placeholder="Default"
          className="tabular-nums"
        />
      )}
    </Field>
  );

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" aria-label="Model">
      {notice ? <Callout tone="warning">{notice}</Callout> : null}
      <Field
        label={required("Name")}
        description="kebab-case. Your code asks for the model by this name."
        error={shownErrors.name ?? null}
      >
        {(control) => (
          <Input
            {...control}
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            placeholder="support-agent"
            aria-required
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
          />
        )}
      </Field>
      <Field label="What it is for" error={shownErrors.description ?? null}>
        {(control) => (
          <Textarea
            {...control}
            value={description}
            onChange={(event) => setDescription(event.currentTarget.value)}
            rows={2}
            placeholder="The model of the support agent."
          />
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,14rem)_1fr]">
        <Field label={required("Provider")} error={shownErrors.provider ?? null}>
          {(control) => (
            <Select
              id={control.id}
              options={providerOptions}
              value={provider}
              onValueChange={(value) => setProvider(value)}
            />
          )}
        </Field>
        <Field
          label={required("Model id")}
          description="As the provider names it."
          error={shownErrors.model ?? null}
        >
          {(control) => (
            <Input
              {...control}
              value={modelId}
              onChange={(event) => setModelId(event.currentTarget.value)}
              placeholder="claude-opus-5-5"
              aria-required
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
            />
          )}
        </Field>
      </div>
      {seen.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-medium text-fg-muted">In your traces, last 30 days</p>
          <div className="flex flex-wrap gap-1.5">
            {seen.slice(0, 8).map((option) => (
              <button
                key={option.model}
                type="button"
                onClick={() => pick(option)}
                aria-pressed={option.model === modelId}
                className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs text-fg-muted transition-colors hover:border-line-active hover:text-fg aria-pressed:border-accent aria-pressed:text-fg"
              >
                <span className="font-mono">{option.model}</span>
                <span className="text-fg-subtle tabular-nums">
                  {fmtCompact(option.calls)} calls
                </span>
                {option.price ? (
                  <span className="text-fg-subtle tabular-nums">
                    ${option.price.input}/${option.price.output}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          <p className="text-xs text-fg-subtle">Price in and out, in USD per 1M tokens.</p>
        </div>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-3">
        {numberField("temperature", "Temperature", "0 to 2", "0.1")}
        {numberField("topP", "Top P", "0 to 1", "0.05")}
        {numberField("maxOutputTokens", "Max output tokens", "A whole number", "1")}
      </div>
      <Field
        label="Other settings"
        description='Optional. A JSON object of numbers, strings and booleans, such as {"reasoningEffort": "high"}.'
        error={shownErrors.settings ?? null}
      >
        {(control) => (
          <Textarea
            {...control}
            value={other}
            onChange={(event) => setOther(event.currentTarget.value)}
            rows={3}
            spellCheck={false}
            className="font-mono text-xs"
          />
        )}
      </Field>
      {model ? null : (
        <Field
          label="Status"
          description="A draft stays in Ratel. A published model is what your agent gets."
        >
          {(control) => (
            <Select
              id={control.id}
              options={STATUS_OPTIONS}
              value={status}
              onValueChange={(value) => setStatus(value as "draft" | "published")}
            />
          )}
        </Field>
      )}
      {shownErrors[""] ? <p className="text-xs text-danger">{shownErrors[""]}</p> : null}
      <div className="mt-1 flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" size="sm" loading={pending}>
          {pending ? "Saving…" : model ? "Save changes" : "Create model"}
        </Button>
      </div>
    </form>
  );
}
