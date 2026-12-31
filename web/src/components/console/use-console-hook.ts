"use client";

import { useSyncExternalStore } from "react";
import {
  type ConsoleHookName,
  hasConsoleHook,
  subscribeConsoleHooks,
} from "@/lib/contracts/console-hooks";

/** Whether the edition answers this hook; draws again when it installs or removes its hooks. */
export function useHasConsoleHook(name: ConsoleHookName): boolean {
  return useSyncExternalStore(
    subscribeConsoleHooks,
    () => hasConsoleHook(name),
    () => false,
  );
}
