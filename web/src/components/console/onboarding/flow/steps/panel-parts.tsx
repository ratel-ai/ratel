"use client";

import { type ReactNode, useState } from "react";

/** A panel's rows, a hairline between them and no box: an account row, then its list. */
export function PanelCard({ children }: { children: ReactNode }) {
  return <div className="w-full [&>*+*]:border-t [&>*+*]:border-line">{children}</div>;
}

/** The top of a preview: a small label that says it is not the person's data yet. */
export function PreviewHeader({ label, detail }: { label: string; detail?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 pb-2">
      <span className="text-xs font-medium text-fg-muted">{label}</span>
      {detail ? <span className="min-w-0 truncate text-xs text-fg-subtle">{detail}</span> : null}
    </div>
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
    <div className="flex items-center gap-3 py-3">
      {avatar && !failed ? (
        // biome-ignore lint/performance/noImgElement: a small remote avatar, no optimisation needed
        <img
          src={avatar}
          alt=""
          className="size-8 shrink-0 rounded-md"
          onError={() => setFailed(true)}
          // An image that failed before hydration fires no error event: check it once mounted.
          ref={(image) => {
            if (image?.complete && image.naturalWidth === 0) setFailed(true);
          }}
        />
      ) : (
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-md bg-hover font-display text-sm font-semibold text-fg"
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
