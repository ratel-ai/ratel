"use client";

import { type ReactNode, useState, useSyncExternalStore } from "react";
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
import { tracesKeyShown } from "@/lib/console/onboarding/traces-key";
import { PushAccessSwitch } from "./push-access-switch";

/**
 * The traces setup of the "is ready" step: the key the naming step just made (while this tab
 * keeps it), the Agent / Human switch, the prompt for the coding agent (with a connect code under
 * `agentConnect`) or the SDK snippets, and whether the traces carry content. With a connect code
 * the prompt saves the key, so the Agent view leaves the key and `keyNote` out.
 */
export function TracesSetup({
  projectId,
  projectName,
  serviceName,
  ratelUrl,
  ingestUrl,
  keyNote,
}: {
  projectId: string;
  projectName: string;
  serviceName: string;
  ratelUrl: string;
  ingestUrl: string;
  /** Where the key goes and how to make one, drawn by the server; the fresh key's row says it too. */
  keyNote?: ReactNode;
}) {
  const [view, setView] = useState<SetupView>("agent");
  const [captureContent, setCaptureContent] = useState(false);
  const [push, setPush] = useState(false);
  const connect = useConnectCode(projectId, view === "agent", push);
  const keyShown = tracesKeyShown({ view, connect });
  const fresh = useSyncExternalStore(
    freshKeys.subscribe,
    () => freshKeys.read(projectId),
    () => undefined,
  );
  return (
    <div className="flex flex-col gap-4">
      <SetupViewControl value={view} onValueChange={setView} className="self-start" />
      {keyShown && fresh ? (
        <ApiKeyRow apiKey={fresh.apiKey} keyRevealable={fresh.keyRevealable} />
      ) : null}
      {view === "agent" ? (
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
          maxHeight={320}
          captureContent={captureContent}
        />
      )}
      {keyShown && !fresh ? keyNote : null}
      {view === "agent" && (connect.code || connect.minting) ? (
        <PushAccessSwitch className="border-t border-line pt-5" on={push} onChange={setPush} />
      ) : null}
      <CaptureConsentPanel
        className="border-t border-line pt-5"
        captureContent={captureContent}
        onCaptureContentChange={setCaptureContent}
      />
    </div>
  );
}
