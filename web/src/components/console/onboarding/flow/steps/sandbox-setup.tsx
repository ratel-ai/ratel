"use client";

import { useConnectCode } from "@/components/console/onboarding/use-connect-code";
import { NewSandboxSteps } from "@/components/console/sandboxes/NewSandboxDialog";

/**
 * The push steps of the sandbox step, with a connect code whose key can push: the prompt's agent
 * runs `ratel connect`, which puts that key in `.env` in place of one that only sends traces.
 */
export function SandboxSetup({
  projectId,
  projectName,
  ratelUrl,
}: {
  projectId: string;
  projectName: string;
  ratelUrl: string;
}) {
  const connect = useConnectCode(projectId, true, true);
  return (
    <NewSandboxSteps
      projectId={projectId}
      projectName={projectName}
      ratelUrl={ratelUrl}
      connectCode={connect.code}
    />
  );
}
