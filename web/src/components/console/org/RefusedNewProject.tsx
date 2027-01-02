"use client";

import { useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { useHasConsoleHook } from "@/components/console/use-console-hook";
import { answerRefusedProject } from "@/lib/console/new-project";
import type { BeforeCreateProjectInput } from "@/lib/contracts/console-hooks";
import {
  PROJECT_LIMIT_PARAM,
  PROJECT_LIMIT_TOLD_VALUE,
  PROJECT_LIMIT_VALUE,
} from "@/lib/platform/projects/limit-param";

/**
 * A person whose new project the server refused lands here with `?limit=projects`. With an
 * edition's hook, that is an ask: the hook answers, one time for each arrival. The address says
 * at once that it was told, so neither a reload nor a new read of the page asks again. `"handled"`
 * also takes the refusal out of the address; `"continue"` leaves the page's reason as it is.
 * Without a hook nothing happens. It draws nothing.
 */
export function RefusedNewProject({ input }: { input: BeforeCreateProjectInput }) {
  const hooked = useHasConsoleHook("beforeCreateProject");
  const refused = useSearchParams().get(PROJECT_LIMIT_PARAM) === PROJECT_LIMIT_VALUE;
  useEffect(() => {
    // The address, not the props: a second run of this effect finds it told.
    if (!hooked || !refused || !moveLimit(PROJECT_LIMIT_VALUE, PROJECT_LIMIT_TOLD_VALUE)) return;
    void answerRefusedProject(input).then((answer) => {
      if (answer === "handled") moveLimit(PROJECT_LIMIT_TOLD_VALUE, null);
    });
  }, [hooked, refused, input]);
  return null;
}

/** Change the address's `limit` from one value to another (null: none); false when it differs. */
function moveLimit(from: string, to: string | null): boolean {
  const url = new URL(window.location.href);
  if (url.searchParams.get(PROJECT_LIMIT_PARAM) !== from) return false;
  if (to) url.searchParams.set(PROJECT_LIMIT_PARAM, to);
  else url.searchParams.delete(PROJECT_LIMIT_PARAM);
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  return true;
}
