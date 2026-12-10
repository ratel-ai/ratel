"use client";

import { useState, useSyncExternalStore } from "react";
import { ApiKeyRow } from "@/components/console/onboarding/ApiKeyRow";
import { CaptureConsentPanel } from "@/components/console/onboarding/CaptureConsentPanel";
import { SdkQuickstart } from "@/components/console/onboarding/SdkQuickstart";
import { useConnectCode } from "@/components/console/onboarding/use-connect-code";
import {
  SetupPromptPanel,
  type SetupView,
  SetupViewControl,
} from "@/components/console/sandboxes/SandboxPromptPanel";
import { onboardingTracesTarget } from "@/lib/console/connect/onboarding";
import { freshKeys } from "@/lib/console/onboarding/fresh-key";

/**
 * The traces setup of the "is ready" step: the key the naming step just made (while this tab
 * keeps it), the Agent / Human switch, the prompt for the coding agent (with a connect code under
 * `agentConnect`) or the SDK snippets, and whether the traces carry content.
 */
export function TracesSetup({
  projectId,
  projectName,
  serviceName,
  ratelUrl,
  ingestUrl,
}: {
  projectId: string;
  projectName: string;
  serviceName: string;
  ratelUrl: string;
  ingestUrl: string;
}) {
  const [view, setView] = useState<SetupView>("agent");
  const [captureContent, setCaptureContent] = useState(false);
  const connectCode = useConnectCode(projectId, view === "agent");
  const fresh = useSyncExternalStore(
    freshKeys.subscribe,
    () => freshKeys.read(projectId),
    () => undefined,
  );
  return (
    <div className="flex flex-col gap-4">
      {fresh ? <ApiKeyRow apiKey={fresh.apiKey} keyRevealable={fresh.keyRevealable} /> : null}
      <SetupViewControl value={view} onValueChange={setView} className="self-start" />
      {view === "agent" ? (
        <SetupPromptPanel
          target={onboardingTracesTarget({
            id: projectId,
            name: projectName,
            slug: serviceName,
            ratelUrl,
            ingestUrl,
            captureContent,
            connectCode,
          })}
        />
      ) : (
        <SdkQuickstart
          endpoint={ingestUrl}
          serviceName={serviceName}
          maxHeight={320}
          captureContent={captureContent}
        />
      )}
      <CaptureConsentPanel
        className="border-t border-line pt-5"
        captureContent={captureContent}
        onCaptureContentChange={setCaptureContent}
      />
    </div>
  );
}
