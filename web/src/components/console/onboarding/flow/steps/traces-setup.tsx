"use client";

import { SegmentedControl } from "@ratel/design-system/tabs";
import Link from "next/link";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { ApiKeyRow } from "@/components/console/onboarding/ApiKeyRow";
import { CaptureConsentPanel } from "@/components/console/onboarding/CaptureConsentPanel";
import { SdkQuickstart } from "@/components/console/onboarding/SdkQuickstart";
import { useConnectCode } from "@/components/console/onboarding/use-connect-code";
import { SetupPromptPanel } from "@/components/console/sandboxes/SandboxPromptPanel";
import { onboardingTracesTarget } from "@/lib/console/connect/onboarding";
import { freshKeys } from "@/lib/console/onboarding/fresh-key";
import { tracesKeyShown } from "@/lib/console/onboarding/traces-key";

/** Where the agent is today: each is one way to send its runs. */
type Way = "agent" | "existing" | "code";

const WAYS = [
  { value: "agent", label: "Coding agent" },
  { value: "existing", label: "Already tracing" },
  { value: "code", label: "By hand" },
] as const;

/**
 * The traces setup of the "is ready" step: three ways to send the agent's runs, by where the
 * agent is today. A coding agent wires it from one prompt (with a connect code under
 * `agentConnect`, which saves the key). An agent that is traced already (OpenTelemetry,
 * OpenInference, OpenLLMetry, Logfire, the Langfuse or LangSmith SDKs) points its exporter here,
 * with no code change; where the edition imports past runs, that is one link from there. Or the
 * SDK by hand. Then whether the traces carry content. The key the naming step just made shows
 * where the way needs it (while this tab keeps it).
 */
export function TracesSetup({
  projectId,
  projectName,
  serviceName,
  ratelUrl,
  ingestUrl,
  keyNote,
  importHref = null,
}: {
  projectId: string;
  projectName: string;
  serviceName: string;
  ratelUrl: string;
  ingestUrl: string;
  /** Where the key goes and how to make one, drawn by the server; the fresh key's row says it too. */
  keyNote?: ReactNode;
  /** The flow's import step, where the edition imports past runs; null where it does not. */
  importHref?: string | null;
}) {
  const [way, setWay] = useState<Way>("agent");
  const [captureContent, setCaptureContent] = useState(false);
  // A key for traces only: the sandbox step, which comes later, mints its own code that can push.
  const connect = useConnectCode(projectId, way === "agent", false);
  const keyShown = tracesKeyShown({ view: way === "agent" ? "agent" : "human", connect });
  const fresh = useSyncExternalStore(
    freshKeys.subscribe,
    () => freshKeys.read(projectId),
    () => undefined,
  );
  return (
    <div className="flex flex-col gap-4">
      <SegmentedControl
        label="Where your agent is today"
        options={WAYS}
        value={way}
        onValueChange={setWay}
        className="self-start"
      />
      {keyShown && fresh ? (
        <ApiKeyRow apiKey={fresh.apiKey} keyRevealable={fresh.keyRevealable} />
      ) : null}
      {way === "agent" ? (
        <SetupPromptPanel
          flat
          target={onboardingTracesTarget({
            id: projectId,
            name: projectName,
            slug: serviceName,
            ratelUrl,
            ingestUrl,
            captureContent,
            connectCode: connect.code,
          })}
        />
      ) : (
        <SdkQuickstart
          endpoint={ingestUrl}
          serviceName={serviceName}
          langs={way === "existing" ? EXISTING : BY_HAND}
          maxHeight={320}
          captureContent={captureContent}
        />
      )}
      {way === "existing" ? (
        <p className="text-pretty text-xs text-fg-subtle">
          Works with OpenTelemetry, OpenInference, OpenLLMetry, Logfire, Langfuse and LangSmith
          spans.{" "}
          {importHref ? (
            <Link
              href={importHref}
              className="text-fg-muted underline decoration-line-strong underline-offset-4 hover:text-fg"
            >
              Import past runs too
            </Link>
          ) : null}
        </p>
      ) : null}
      {keyShown && !fresh ? keyNote : null}
      <CaptureConsentPanel
        className="border-t border-line pt-5"
        captureContent={captureContent}
        onCaptureContentChange={setCaptureContent}
      />
    </div>
  );
}

/** An exporter that already runs needs the address and the key; by hand, the SDK or curl. */
const EXISTING = ["otel"] as const;
const BY_HAND = ["typescript", "python", "curl"] as const;
