"use client";

import { cn } from "@ratel/design-system/cn";
import { Skeleton } from "@ratel/design-system/states";
import type { ReactNode } from "react";
import { useCardLook } from "@/components/console/agent/CardLook";

/** What the evidence of the setup cards is built from. */

/**
 * The height of a setup card's evidence, and of its skeleton: a card keeps its size as it loads. In
 * one column the body takes the room it needs. A `centered` body stands in the middle of its room in
 * the `plain` look, and at its top in the deck.
 */
const SETUP_BODY = {
  deck: { body: "@min-[870px]/split:min-h-66", centered: "@min-[870px]/split:min-h-66" },
  plain: {
    body: "@min-[870px]/split:min-h-72",
    centered: "justify-center @min-[870px]/split:min-h-72",
  },
} as const;

export const useSetupBody = () => SETUP_BODY[useCardLook()];

export function SetupSkeleton() {
  const { body } = useSetupBody();
  return (
    <div role="status" aria-busy="true" className={cn("flex flex-col", body)}>
      <span className="sr-only">Loading</span>
      <Skeleton className="min-h-40 w-full flex-1" />
    </div>
  );
}

/** A thing in one row: its icon, its name, a few words under it, and an action at the end. */
export function SetupRow({
  icon,
  name,
  detail,
  children,
}: {
  icon: ReactNode;
  name: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex min-h-16 items-center gap-3.5 py-3">
      <span aria-hidden className="shrink-0 text-fg-subtle [&_svg]:size-4.5">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium text-fg [overflow-wrap:anywhere]">{name}</span>
        {detail ? <span className="text-ui text-pretty text-fg-subtle">{detail}</span> : null}
      </span>
      {children}
    </li>
  );
}

export function SetupRows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="flex flex-col divide-y divide-line">
      {children}
    </ul>
  );
}

export function Switch({
  label,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-120 after:absolute after:-inset-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-60",
        checked ? "bg-success" : "bg-line-strong",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "inline-block size-4 rounded-full bg-art-cream shadow-sm transition-transform duration-200 ease-out motion-reduce:transition-none",
          checked ? "translate-x-[18px]" : "translate-x-0.5",
        )}
      />
    </button>
  );
}
