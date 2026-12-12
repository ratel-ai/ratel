import { buttonVariants } from "@ratel/design-system/button-variants";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import type { LimitNotice } from "@/lib/contracts/entitlements";
import type { IndexAllowance } from "@/lib/ingest/properties/limit";

/**
 * How many properties of its own the project indexes, of how many, and the edition's notice when
 * there is no room for one more: a person reads it before they try.
 */
export function TracePropertiesLimit({ allowance }: { allowance: IndexAllowance }) {
  const { used, limit, notice } = allowance;
  const counted = limit > 0 && Number.isFinite(limit) ? `${used} of ${limit}` : `${used}`;
  return (
    <>
      <p className="text-ui text-fg-muted">
        Your own properties: <span className="font-medium text-fg">{counted} indexed</span>.
        Standard properties do not count.
      </p>
      {notice ? (
        <Callout
          tone="warning"
          title="You cannot index more of your own properties"
          action={notice.action ? <LimitActionLink action={notice.action} /> : undefined}
        >
          {notice.message}
        </Callout>
      ) : null}
    </>
  );
}

/** The link of a notice: what a person can do next. */
export function LimitActionLink({ action }: { action: NonNullable<LimitNotice["action"]> }) {
  return (
    <Link href={action.href} className={buttonVariants({ variant: "secondary", size: "sm" })}>
      {action.label}
    </Link>
  );
}
