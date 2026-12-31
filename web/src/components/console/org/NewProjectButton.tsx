"use client";

import { Button } from "@ratel/design-system/button";
import { Plus } from "lucide-react";
import { type FormEvent, useRef, useTransition } from "react";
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
  const asking = useRef(false);
  const [opening, startOpening] = useTransition();

  function onSubmit(event: FormEvent) {
    if (!hooked) return;
    event.preventDefault();
    if (asking.current) return;
    asking.current = true;
    // The action itself, not a second submit: the browser drops one made inside this event.
    void askForNewProject({ ...input.organization, projectUse: input }, () =>
      startOpening(() => action()),
    ).finally(() => {
      asking.current = false;
    });
  }

  return (
    <form action={action} onSubmit={onSubmit}>
      <SubmitButton disabled={input.atLimit && !hooked} opening={opening} />
    </form>
  );
}

function SubmitButton({ disabled, opening }: { disabled: boolean; opening: boolean }) {
  const pending = useFormStatus().pending || opening;
  return (
    <Button type="submit" variant="primary" disabled={disabled} loading={pending}>
      {pending ? null : <Plus aria-hidden />}
      {/* In its own element: page translation replaces bare text, and React would throw when it puts
          the icon back before it. */}
      <span>{pending ? "Opening…" : "New project"}</span>
    </Button>
  );
}
