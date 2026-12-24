import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { evalsApi, send } from "../request";

/** One change of a server: sends it, then the page reads the server again. */
export function useServerChange(projectId: string, serverId: string) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const base = `${evalsApi(projectId)}/servers/${serverId}`;

  /** `done`: runs when the change is on screen. */
  function change(
    method: "POST" | "PUT",
    path: string,
    body: unknown,
    title: string,
    done?: () => void,
  ) {
    setError(null);
    startTransition(async () => {
      const answer = await send(method, `${base}/${path}`, body);
      if (!answer.ok) {
        setError(answer.message);
        return;
      }
      startTransition(() => {
        router.refresh();
        done?.();
      });
      toast({ title, tone: "success" });
    });
  }
  return { base, change, pending, error };
}
