import { cn } from "@ratel/design-system/cn";
import type { ReactNode } from "react";

/**
 * The raised surface every first-run step sits on: a hairline border and one soft shadow, so the
 * content reads the same over any backdrop. `default` to name the project, `wide` for the key
 * reveal, `flow` for the step-by-step setup with its stepper.
 */
export function OnboardingCard({
  children,
  size = "default",
  className,
}: {
  children: ReactNode;
  size?: "default" | "wide" | "flow";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "card-enter w-full rounded-xl border border-line bg-raised p-6 shadow-[0_24px_60px_-32px_color-mix(in_srgb,var(--ds-shadow-ink,black)_90%,transparent)] sm:p-8",
        size === "default" && "mx-auto max-w-lg",
        size === "wide" && "mx-auto max-w-2xl",
        size === "flow" && "mx-auto max-w-4xl",
        className,
      )}
    >
      {children}
    </div>
  );
}
