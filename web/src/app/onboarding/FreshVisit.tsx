"use client";

import { type ReactNode, useLayoutEffect, useState } from "react";

/**
 * Next keeps a page that the person left, hidden and with its state. What stands in here starts new at
 * each visit, and is not in the document between two visits.
 */
export function FreshVisit({ children }: { children: ReactNode }) {
  const [here, setHere] = useState(true);
  // These run when Next shows and hides the page, not only when it mounts it.
  useLayoutEffect(() => {
    setHere(true);
    return () => setHere(false);
  }, []);
  return here ? children : null;
}
