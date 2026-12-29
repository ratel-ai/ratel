"use client";

import { useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { useHasConsoleHook } from "@/components/console/use-console-hook";
import { answerRefusedProject } from "@/lib/console/new-project";
import type { BeforeCreateProjectInput } from "@/lib/contracts/console-hooks";
import { PROJECT_LIMIT_PARAM, PROJECT_LIMIT_VALUE } from "@/lib/platform/projects/capacity";

/**
 * A person whose new project the server refused lands here with `?limit=projects`. With an
 * edition's hook, the parameter leaves the address and the hook answers, one time for each
 * arrival. Without one, nothing happens. It draws nothing: the page says the reason.
 */
export function RefusedNewProject({ input }: { input: BeforeCreateProjectInput }) {
  const hooked = useHasConsoleHook("beforeCreateProject");
  const refused = useSearchParams().get(PROJECT_LIMIT_PARAM) === PROJECT_LIMIT_VALUE;
  useEffect(() => {
    if (!hooked || !refused) return;
    // The address, not the props: a second run of this effect finds the parameter gone.
    const url = new URL(window.location.href);
    if (url.searchParams.get(PROJECT_LIMIT_PARAM) !== PROJECT_LIMIT_VALUE) return;
    url.searchParams.delete(PROJECT_LIMIT_PARAM);
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    void answerRefusedProject(input);
  }, [hooked, refused, input]);
  return null;
}
