"use client";

import type { LucideIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

/** One bordered surface that holds a panel's state: an account row, then its list. */
export function PanelCard({ children }: { children: ReactNode }) {
  return (
    <div className="w-full overflow-hidden rounded-lg border border-line bg-app/40 [&>*+*]:border-t [&>*+*]:border-line">
      {children}
    </div>
  );
}

/** The top of a preview: a small label that says it is not the person's data yet. */
export function PreviewHeader({ label, detail }: { label: string; detail?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2">
      <span className="eyebrow">{label}</span>
      {detail ? <span className="min-w-0 truncate text-xs text-fg-subtle">{detail}</span> : null}
    </div>
  );
}

/** What the integration reads and writes, one short line each, in a card under a small label. */
export function PermissionList({
  label,
  items,
}: {
  label: string;
  items: { icon: LucideIcon; text: string }[];
}) {
  return (
    <PanelCard>
      <PreviewHeader label={label} />
      <ul className="divide-y divide-line">
        {items.map(({ icon: Icon, text }) => (
          <li key={text} className="flex items-start gap-3 px-4 py-3 text-ui text-fg">
            <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-subtle" strokeWidth={1.5} />
            <span className="min-w-0">{text}</span>
          </li>
        ))}
      </ul>
    </PanelCard>
  );
}

/** The account or workspace the integration is connected to: its picture, name and an action. */
export function AccountRow({
  avatar,
  name,
  detail,
  action,
}: {
  /** An image address; the initial shows when it is absent or fails. */
  avatar?: string;
  name: string;
  detail?: ReactNode;
  action?: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      {avatar && !failed ? (
        // biome-ignore lint/performance/noImgElement: a small remote avatar, no optimisation needed
        <img
          src={avatar}
          alt=""
          className="size-8 shrink-0 rounded-md border border-line"
          onError={() => setFailed(true)}
          // An image that failed before hydration fires no error event: check it once mounted.
          ref={(image) => {
            if (image?.complete && image.naturalWidth === 0) setFailed(true);
          }}
        />
      ) : (
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line-strong bg-raised font-display text-sm font-semibold text-fg"
        >
          {name.slice(0, 1).toUpperCase()}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          translate="no"
          className="line-clamp-2 text-ui font-medium text-fg [overflow-wrap:anywhere]"
          title={name}
        >
          {name}
        </span>
        {detail ? <span className="truncate text-xs text-fg-subtle">{detail}</span> : null}
      </span>
      {action}
    </div>
  );
}
