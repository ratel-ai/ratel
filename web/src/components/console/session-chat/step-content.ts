"use client";

import { createContext, useContext } from "react";
import { loadStepContentAction, type StepContentResult } from "@/lib/views/session-chat/actions";
import type { StepContentRequest } from "@/lib/views/session-chat/inspect-load";

/**
 * Where the step inspector reads a step's stored text from: the console's
 * server action, unless a <StepContentLoaderContext.Provider> gives another
 * loader.
 */
export type StepContentLoader = (
  projectId: string,
  request: StepContentRequest,
) => Promise<StepContentResult>;

export const StepContentLoaderContext = createContext<StepContentLoader>(loadStepContentAction);

export function useStepContentLoader(): StepContentLoader {
  return useContext(StepContentLoaderContext);
}
