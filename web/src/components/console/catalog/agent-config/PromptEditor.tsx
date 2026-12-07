"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Field, Input, Textarea } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { Callout } from "@ratel/design-system/states";
import { type FormEvent, useState } from "react";
import {
  createPromptInput,
  editPromptInput,
  promptVariables,
} from "@/lib/catalog/agent-config/domain";
import type { PromptRecord } from "@/lib/catalog/agent-config/serialize";
import { fieldErrors, required, STATUS_OPTIONS } from "./form";

/**
 * Create or edit a prompt. It runs the route's own Zod schema before it hands a body up, and
 * shows the `{{variables}}` the text uses as it is typed. The parent owns the request, the
 * version conflict and the name conflict.
 */
export function PromptEditor({
  prompt,
  pending,
  notice,
  serverErrors,
  onCancel,
  onSubmit,
}: {
  prompt?: PromptRecord;
  pending: boolean;
  notice?: string | null;
  serverErrors?: Record<string, string>;
  onCancel: () => void;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const [name, setName] = useState(prompt?.name ?? "");
  const [description, setDescription] = useState(prompt?.description ?? "");
  const [text, setText] = useState(prompt?.text ?? "");
  const [status, setStatus] = useState<"draft" | "published">("draft");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const variables = promptVariables(text);
  const shownErrors = { ...serverErrors, ...errors };

  const changes = prompt
    ? Object.fromEntries(
        (
          [
            ["name", name, prompt.name],
            ["description", description, prompt.description],
            ["text", text, prompt.text],
          ] as const
        ).filter(([, next, before]) => next !== before),
      )
    : null;
  const canSave = !prompt || Object.keys(changes ?? {}).length > 0;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (prompt) {
      const body = { expectedVersion: prompt.version, ...changes };
      const parsed = editPromptInput.safeParse(body);
      if (!parsed.success) return setErrors(fieldErrors(parsed.error.issues));
      setErrors({});
      onSubmit(body);
      return;
    }
    const body = { name, description, text, status };
    const parsed = createPromptInput.safeParse(body);
    if (!parsed.success) return setErrors(fieldErrors(parsed.error.issues));
    setErrors({});
    onSubmit(body);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" aria-label="Prompt">
      {notice ? <Callout tone="warning">{notice}</Callout> : null}
      <Field
        label={required("Name")}
        description="kebab-case. Your code asks for the prompt by this name."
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
            placeholder="The system prompt of the support agent."
          />
        )}
      </Field>
      <Field
        label={required("Text")}
        description={
          <span className="flex flex-wrap items-center gap-1.5">
            {variables.length > 0 ? (
              <>
                Variables:
                {variables.map((variable) => (
                  <Badge key={variable}>
                    <span className="font-mono">{variable}</span>
                  </Badge>
                ))}
              </>
            ) : (
              <>
                Write <code className="font-mono">{"{{name}}"}</code> where your agent fills a value
                on each turn.
              </>
            )}
          </span>
        }
        error={shownErrors.text ?? null}
      >
        {(control) => (
          <Textarea
            {...control}
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
            rows={16}
            placeholder={
              "You are the support agent for {{company}}.\nLook up the order before you refund it."
            }
            aria-required
            spellCheck={false}
            className="font-mono text-xs"
          />
        )}
      </Field>
      {prompt ? null : (
        <Field
          label="Status"
          description="A draft stays in Ratel. A published prompt is what your agent gets."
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
        <Button type="submit" variant="primary" size="sm" loading={pending} disabled={!canSave}>
          {pending ? "Saving…" : prompt ? "Save changes" : "Create prompt"}
        </Button>
      </div>
    </form>
  );
}
