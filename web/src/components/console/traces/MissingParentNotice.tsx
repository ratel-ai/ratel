import { Callout } from "@ratel/design-system/states";
import { CopyChangeButton } from "@/components/console/fixes/CopyChangeButton";
import type { MissingParent } from "@/lib/synthesis/traces/top-span";
import { missingParentPrompt } from "@/lib/synthesis/traces/v2/missing-parent-prompt";

/**
 * A run whose parent span was not received: what its duration covers and, with a trace id, the
 * prompt that finds the cause.
 */
export function MissingParentNotice({
  missing,
  traceId,
}: {
  missing: MissingParent;
  traceId?: string | null;
}) {
  return (
    <Callout
      title="Parent span was not received"
      action={
        traceId ? (
          <CopyChangeButton
            text={missingParentPrompt(traceId, missing)}
            label="Copy prompt"
            variant="secondary"
          />
        ) : null
      }
    >
      The duration covers only the spans that Ratel received. The request can be longer.
    </Callout>
  );
}
