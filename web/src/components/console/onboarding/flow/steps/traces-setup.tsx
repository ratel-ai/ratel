"use client";

import {
  Cable,
  ChevronLeft,
  ChevronRight,
  Code,
  Download,
  type LucideIcon,
  Sparkles,
} from "lucide-react";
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

const WAYS: readonly { value: Way; name: string; detail: string; icon: LucideIcon }[] = [
  {
    value: "agent",
    name: "My coding agent sets it up",
    detail: "Claude Code, Cursor, Codex: one prompt.",
    icon: Sparkles,
  },
  {
    value: "existing",
    name: "I already trace my agent",
    detail: "Langfuse, LangSmith, OpenTelemetry: point it here.",
    icon: Cable,
  },
  {
    value: "code",
    name: "I add the SDK myself",
    detail: "TypeScript, Python or curl.",
    icon: Code,
  },
];

/**
 * The traces setup of the "is ready" step. It opens on one question, where the agent is today,
 * as a short list: a coding agent wires it from one prompt (with a connect code under
 * `agentConnect`, which saves the key); an agent that is traced already (OpenTelemetry,
 * OpenInference, OpenLLMetry, Logfire, the Langfuse or LangSmith SDKs) points its exporter here,
 * with no code change; or the SDK by hand. Where the edition imports past runs, that is a fourth
 * row, to the flow's import step. A row opens its way in place, with the way back to the list.
 * Then whether the traces carry content. The key the naming step just made shows where the way
 * needs it (while this tab keeps it).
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
  const [way, setWay] = useState<Way | null>(null);
  const [captureContent, setCaptureContent] = useState(false);
  // A key for traces only: the sandbox step, which comes later, mints its own code that can push.
  const connect = useConnectCode(projectId, way === "agent", false);
  const keyShown = tracesKeyShown({ view: way === "agent" ? "agent" : "human", connect });
  const fresh = useSyncExternalStore(
    freshKeys.subscribe,
    () => freshKeys.read(projectId),
    () => undefined,
  );
  if (way === null) {
    return (
      <div className="onboarding-beat flex flex-col gap-2">
        {WAYS.map((item) => (
          <WayRow key={item.value} {...item} onPick={() => setWay(item.value)} />
        ))}
        {importHref ? (
          <WayRow
            name="Import my past runs"
            detail="From Langfuse, LangSmith or Postgres."
            icon={Download}
            href={importHref}
          />
        ) : null}
      </div>
    );
  }
  const picked = WAYS.find((item) => item.value === way);
  return (
    <div key={way} className="onboarding-beat flex flex-col gap-4">
      <button
        type="button"
        onClick={() => setWay(null)}
        className="-ml-1 inline-flex items-center gap-1 self-start rounded-md px-1 py-0.5 text-xs text-fg-subtle transition-colors duration-120 hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
      >
        <ChevronLeft aria-hidden className="size-3.5" />
        {picked?.name}
      </button>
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
      {keyShown && !fresh ? keyNote : null}
      <CaptureConsentPanel
        className="border-t border-line pt-5"
        captureContent={captureContent}
        onCaptureContentChange={setCaptureContent}
      />
    </div>
  );
}

/** One way in, as a row of the step's list: what it is, for whom, and that it opens. */
function WayRow({
  name,
  detail,
  icon: Icon,
  onPick,
  href,
}: {
  name: string;
  detail: string;
  icon: LucideIcon;
  onPick?: () => void;
  /** A way that is another step of the flow (the import). */
  href?: string;
}) {
  const row =
    "flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left ring-1 ring-line/40 transition-colors duration-150 hover:bg-hover/60 focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none";
  const content = (
    <>
      <Icon aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-fg-subtle" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-ui font-medium text-fg">{name}</span>
        <span className="text-xs text-pretty text-fg-subtle">{detail}</span>
      </span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-faint" />
    </>
  );
  return href ? (
    <Link href={href} className={row}>
      {content}
    </Link>
  ) : (
    <button type="button" onClick={onPick} className={row}>
      {content}
    </button>
  );
}

/** An exporter that already runs needs the address and the key; by hand, the SDK or curl. */
const EXISTING = ["otel"] as const;
const BY_HAND = ["typescript", "python", "curl"] as const;
