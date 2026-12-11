"use client";

import { Autocomplete } from "@ratel/design-system/autocomplete";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { slackChannelsAction } from "@/app/(console)/project/[projectId]/settings/notifications/actions";
import { setCardChannelAction } from "@/app/(console)/project/[projectId]/settings/notifications/card-channel-actions";
import type { CardChannel } from "@/lib/agents/slack/store";
import type { ChannelsResult } from "@/lib/views/slack/connection-actions";

/** The project agent's channel, picked in place: one row under the workspace. */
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
  const [saving, startSave] = useTransition();

  useEffect(() => {
    if (!canPick) return;
    let current = true;
    void slackChannelsAction(projectId).then((result) => {
      if (current) setList(result);
    });
    return () => {
      current = false;
    };
  }, [projectId, canPick]);

  function save(channelId: string) {
    startSave(async () => {
      const result = await setCardChannelAction(projectId, channelId);
      if (!result.ok) {
        toast({ title: "Couldn't set the channel", description: result.error, tone: "danger" });
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <span className="text-ui text-fg-muted">Channel</span>
      {canPick ? (
        <Autocomplete
          label="Channel"
          placeholder={
            channel ? `#${channel.channelName}` : list === null ? "Reading…" : "Pick a channel…"
          }
          items={(list?.ok ? list.channels : []).map(({ id, name, isPrivate }) => ({
            id,
            label: `#${name}`,
            hint: isPrivate ? "Private" : undefined,
          }))}
          empty={list === null ? "Reading the channels…" : "No channel matches"}
          onPick={({ id }) => save(id)}
          className={saving ? "max-w-none opacity-60 sm:w-72" : "max-w-none sm:w-72"}
        />
      ) : (
        <span translate="no" className="truncate text-ui text-fg">
          {channel ? `#${channel.channelName}` : "None yet"}
        </span>
      )}
    </div>
  );
}
