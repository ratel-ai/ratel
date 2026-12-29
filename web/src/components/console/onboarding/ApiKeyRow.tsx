"use client";

import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { CopyButton } from "@ratel/design-system/code";
import { maskSecret } from "@ratel/design-system/mask";
import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { onboardingKeyNote } from "@/lib/console/onboarding/key-note";
import { QUICKSTART_KEY_ENV } from "@/lib/console/onboarding/quickstart";

/**
 * The secret key that the welcome card made: the person sets it as `RATEL_API_KEY` themselves, so
 * neither the prompt nor the snippets carry it. Masked until asked, copied in one click.
 */
export function ApiKeyRow({
  apiKey,
  keyRevealable,
  className,
}: {
  apiKey: string;
  keyRevealable: boolean;
  className?: string;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className={cn(className)}>
      <div className="flex h-10 items-center gap-1 rounded-lg border border-line bg-rail pr-1.5 pl-3">
        <span className="mr-2 shrink-0 text-xs text-fg-subtle">API key</span>
        <code translate="no" className="min-w-0 flex-1 truncate font-mono text-xs text-fg">
          {shown ? apiKey : maskSecret(apiKey)}
        </code>
        <IconButton
          label={shown ? "Hide key" : "Show key"}
          size="icon-sm"
          icon={shown ? <EyeOff /> : <Eye />}
          onClick={() => setShown((current) => !current)}
        />
        <CopyButton text={apiKey} label="Copy key" />
      </div>
      <p className="mt-2 text-xs text-fg-subtle">
        Set it as <code className="font-mono text-fg-muted">{QUICKSTART_KEY_ENV}</code> where your
        agent runs. {onboardingKeyNote(keyRevealable)}
      </p>
    </div>
  );
}
