"use client";

import { Button } from "@ratel/design-system/button";
import { Field, Input } from "@ratel/design-system/input";
import { useActionState } from "react";
import type { AuthFormState } from "./actions";

export type AuthField = {
  name: string;
  label: string;
  type?: "email" | "password" | "text";
  autoComplete?: string;
  description?: string;
  defaultValue?: string;
};

/** A sign-in or setup form: its fields, the action's error, and one submit button. */
export function AuthForm({
  action,
  fields,
  hidden = {},
  submit,
}: {
  action: (state: AuthFormState, form: FormData) => Promise<AuthFormState>;
  fields: AuthField[];
  hidden?: Record<string, string>;
  submit: string;
}) {
  const [state, formAction, pending] = useActionState(action, { error: null });
  return (
    <form action={formAction} className="flex flex-col gap-4">
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {fields.map((field, index) => (
        <Field key={field.name} label={field.label} description={field.description}>
          {(control) => (
            <Input
              {...control}
              name={field.name}
              type={field.type ?? "text"}
              autoComplete={field.autoComplete}
              defaultValue={field.defaultValue}
              autoFocus={index === 0}
              required
            />
          )}
        </Field>
      ))}
      {state.error ? (
        <p role="alert" className="text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? "One moment…" : submit}
      </Button>
    </form>
  );
}
