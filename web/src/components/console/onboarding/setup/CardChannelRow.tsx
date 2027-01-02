"use client";

import { Autocomplete } from "@ratel/design-system/autocomplete";
import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { toast } from "@ratel/design-system/toast";
import { Hash } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useState, useTransition } from "react";
import { slackChannelsAction } from "@/app/(console)/project/[projectId]/settings/notifications/actions";
import { setCardChannelAction } from "@/app/(console)/project/[projectId]/settings/notifications/card-channel-actions";
import type { CardChannel } from "@/lib/agents/slack/store";
import { orUnreachable } from "@/lib/console/background-read";
import type { ChannelsResult } from "@/lib/views/slack/connection-actions";

/**
 * The project agent's channel, in one row under the workspace: the channel with "Change" once
 * picked, else a picker. The pick shows at once and dims until it is saved.
 */
export function CardChannelRow({
  projectId,
  channel,
  canPick,
}: {
  projectId: string;
  channel: CardChannel | null;
  canPick: boolean;
}) {
  const router = useRouter();
  const [list, setList] = useState<ChannelsResult | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, startSave] = useTransition();
  const [shown, setShown] = useOptimistic(channel ? `#${channel.channelName}` : null);
  const picking = canPick && (editing || shown === null);

  useEffect(() => {
    if (!picking || list !== null) return;
    let current = true;
    void orUnreachable(() => slackChannelsAction(projectId)).then((result) => {
      if (current) setList(result);
    });
    return () => {
      current = false;
    };
  }, [projectId, picking, list]);

  function save(item: { id: string; label: string }) {
    setEditing(false);
    startSave(async () => {
      setShown(item.label);
      const result = await setCardChannelAction(projectId, item.id);
      if (!result.ok) {
        toast({ title: "Couldn't set the channel", description: result.error, tone: "danger" });
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="flex min-h-14 items-center justify-between gap-3 py-2">
      <span className="flex min-w-0 items-center gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-hover text-fg-muted">
          <Hash aria-hidden className="size-4" strokeWidth={1.5} />
        </span>
        {picking ? null : (
          <span className="flex min-w-0 flex-col">
            <span
              translate="no"
              className={cn("truncate text-ui font-medium text-fg", saving && "opacity-60")}
            >
              {shown ?? "No channel yet"}
            </span>
            <span className="text-xs text-fg-subtle">Where the agent posts</span>
          </span>
        )}
      </span>
      {picking ? (
        <Autocomplete
          label="Channel"
          placeholder={list === null ? "Reading the channels…" : "Pick a channel…"}
          items={(list?.ok ? list.channels : []).map(({ id, name, isPrivate }) => ({
            id,
            label: `#${name}`,
            hint: isPrivate ? "Private" : undefined,
          }))}
          empty={
            list === null ? "Reading the channels…" : list.ok ? "No channel matches" : list.error
          }
          onPick={save}
          className="max-w-none min-w-0 flex-1"
        />
      ) : canPick ? (
        <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
          Change
        </Button>
      ) : null}
    </div>
  );
}
