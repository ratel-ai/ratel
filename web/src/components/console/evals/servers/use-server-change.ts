import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { evalsApi, send } from "../request";

type Request = { method: "POST" | "PUT"; path: string; body?: unknown };
export type ServerChange = ReturnType<typeof useServerChange>;

/** One change of a server: sends it, then the page reads the server again. */
export function useServerChange(projectId: string, serverId: string) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const base = `${evalsApi(projectId)}/servers/${serverId}`;

  /** `next`: a second request, only when the first one worked. `done`: runs when the change is on screen. */
  function change(
    method: Request["method"],
    path: string,
    body: unknown,
    title: string,
    { next, done }: { next?: Request; done?: () => void } = {},
  ) {
    setError(null);
    startTransition(async () => {
      let answer = await send(method, `${base}/${path}`, body);
      const saved = answer.ok;
      if (answer.ok && next) answer = await send(next.method, `${base}/${next.path}`, next.body);
      if (!answer.ok) setError(answer.message);
      const { ok } = answer;
      // A first request that worked is on the server, also when the second one did not work.
      if (saved) {
        startTransition(() => {
          router.refresh();
          if (ok) done?.();
        });
      }
      if (ok) toast({ title, tone: "success" });
    });
  }
  return { base, change, pending, error };
}
