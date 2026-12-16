"use client";

import { createContext, type ReactNode, useContext } from "react";

/**
 * The `sandboxVersionSource` switch for the sandbox on screen (`SandboxDetailModel.versionSource`).
 * Off (and outside a provider), each version is named by its short commit and id, as before the
 * switch. Remove this file with the switch.
 */
const VersionSourceContext = createContext(false);

export function VersionSourceProvider({ on, children }: { on: boolean; children: ReactNode }) {
  return <VersionSourceContext.Provider value={on}>{children}</VersionSourceContext.Provider>;
}

export function useVersionSource(): boolean {
  return useContext(VersionSourceContext);
}

/** The name of a version with the switch off: its short commit with a star, else its short id. */
export function shortCommit(version: {
  commit: string | null;
  id: string;
  dirty: boolean;
}): string {
  return `${version.commit?.slice(0, 7) ?? version.id.slice(0, 8)}${version.dirty ? "*" : ""}`;
}
