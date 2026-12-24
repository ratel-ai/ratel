import { useRouter } from "next/navigation";
import { useEffect } from "react";

const REFRESH_MS = 4_000;

/** Reads the page again every few seconds while work runs, so its end shows with no reload. */
export function useRefreshWhile(running: boolean): void {
  const router = useRouter();
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [running, router]);
}
