"use client";

import { Button } from "@ratel/design-system/button";
import { Plus } from "lucide-react";
import { type FormEvent, useRef } from "react";
import { useFormStatus } from "react-dom";
import { useHasConsoleHook } from "@/components/console/use-console-hook";
import { askForNewProject } from "@/lib/console/new-project";
import type { BeforeCreateProjectInput } from "@/lib/contracts/console-hooks";

/**
 * "New project": submits the existing creation action, which refuses at the
 * plan's cap and otherwise opens onboarding for this organization. At the cap
 * the button stays visible but off, and the page says why. An edition's hook
 * answers before the submit, so with one the button is on at the cap too.
 */
export function NewProjectButton({
  action,
  input,
}: {
  action: () => Promise<void>;
  input: BeforeCreateProjectInput;
}) {
  const hooked = useHasConsoleHook("beforeCreateProject");
  const form = useRef<HTMLFormElement>(null);
  const step = useRef<"idle" | "asking" | "go">("idle");

  function onSubmit(event: FormEvent) {
    if (!hooked || step.current === "go") {
      step.current = "idle";
      return;
    }
    event.preventDefault();
    if (step.current === "asking") return;
    step.current = "asking";
    void askForNewProject({ ...input.organization, projectUse: input }, () => {
      step.current = "go";
      form.current?.requestSubmit();
    }).finally(() => {
      step.current = "idle";
    });
  }

  return (
    <form ref={form} action={action} onSubmit={onSubmit}>
      <SubmitButton disabled={input.atLimit && !hooked} />
    </form>
  );
}

function SubmitButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="primary" disabled={disabled} loading={pending}>
      {pending ? null : <Plus aria-hidden />}
      {/* In its own element: page translation replaces bare text, and React would throw when it puts
          the icon back before it. */}
      <span>{pending ? "Opening…" : "New project"}</span>
    </Button>
  );
}
