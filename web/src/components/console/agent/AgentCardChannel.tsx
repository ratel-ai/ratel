"use client";

import { Autocomplete } from "@ratel/design-system/autocomplete";
import { Button } from "@ratel/design-system/button";
import { Section } from "@ratel/design-system/section";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { slackChannelsAction } from "@/app/(console)/project/[projectId]/settings/notifications/actions";
import { setCardChannelAction } from "@/app/(console)/project/[projectId]/settings/notifications/card-channel-actions";
import type { CardChannel } from "@/lib/agents/slack/store";
import { orUnreachable } from "@/lib/console/background-read";
import type { ChannelsResult } from "@/lib/views/slack/connection-actions";

/**
 * The one Slack channel where the project agent posts each new card, with its buttons (D25).
 * Every member sees it; an organization admin picks it or clears it.
 */
export function AgentCardChannel({
  projectId,
  channel,
  isAdmin,
}: {
  projectId: string;
  /** Null: the cards stay in the console. */
  channel: CardChannel | null;
  isAdmin: boolean;
}) {
  const router = useRouter();
  const [list, setList] = useState<ChannelsResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSave] = useTransition();

  useEffect(() => {
    if (!isAdmin) return;
    let current = true;
    void orUnreachable(() => slackChannelsAction(projectId)).then((result) => {
      if (current) setList(result);
    });
    return () => {
      current = false;
    };
  }, [projectId, isAdmin]);

  function save(channelId: string | null) {
    setError(null);
    startSave(async () => {
      const result = await setCardChannelAction(projectId, channelId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast({
        title: result.channel
          ? `Cards go to #${result.channel.channelName}`
          : "Cards stay in the console",
        tone: "success",
      });
      router.refresh();
    });
  }

  return (
    <Section
      title="Agent cards"
      description="Each new card of the project agent arrives in this channel as one message. Its buttons accept, reject, skip, defer or ack it, and it stays in sync with the console."
      actions={
        isAdmin && channel ? (
          <Button size="sm" onClick={() => save(null)} loading={saving}>
            Stop posting
          </Button>
        ) : null
      }
    >
      <div className="flex max-w-xl flex-col gap-3">
        <p className="text-ui">
          {channel ? (
            <>
              Cards go to <span className="font-medium">#{channel.channelName}</span>.
            </>
          ) : (
            <span className="text-fg-muted">No channel: the cards stay in the console.</span>
          )}
        </p>
        {isAdmin ? (
          <Autocomplete
            label={channel ? "Change the channel" : "Pick a channel"}
            placeholder={
              list === null ? "Reading the channels…" : saving ? "Saving…" : "Pick a channel…"
            }
            items={(list?.ok ? list.channels : []).map(({ id, name, isPrivate }) => ({
              id,
              label: `#${name}`,
              hint: isPrivate ? "Private" : undefined,
            }))}
            empty={list === null ? "Reading the channels…" : "No channel matches"}
            onPick={({ id }) => save(id)}
            className="max-w-none"
          />
        ) : (
          <p className="text-xs text-fg-muted">An organization admin picks the channel.</p>
        )}
        {error || (list && !list.ok) ? (
          <p role="alert" className="text-xs text-danger">
            {error ?? (list && !list.ok ? list.error : null)}
          </p>
        ) : null}
        <p className="text-xs text-fg-muted">
          A person who presses a button the first time connects their Slack account to Ratel once.
        </p>
      </div>
    </Section>
  );
}
