"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useRef } from "react";
import { stackHref } from "./stack-href";

/**
 * `router.push` for links the server built from the page on screen, such as filter chips. While a
 * push is still loading (`pending`), the next one keeps its change instead of undoing it.
 */
export function useStackedPush(pending: boolean): (href: string) => void {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const pushed = useRef<string | null>(null);
  return (href: string) => {
    const query = params.toString();
    const current = query ? `${pathname}?${query}` : pathname;
    const target = pending && pushed.current ? stackHref(current, pushed.current, href) : href;
    pushed.current = target;
    router.push(target, { scroll: false });
  };
}
