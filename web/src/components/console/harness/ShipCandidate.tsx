"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Dialog, DialogClose, DialogContent } from "@ratel/design-system/dialog";
import { Callout } from "@ratel/design-system/states";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { shipHarnessCandidateAction } from "@/app/(console)/project/[projectId]/improvement/harness/actions";
import { formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { ShipView } from "@/lib/views/harness/page-model";

const ABOUT = {
  prompt: {
    title: "Approve and ship the new prompt",
    text: "It becomes the live version of this Catalog prompt. An agent that reads the prompt from Ratel uses it on its next read. You can publish the old version again from the prompt's history.",
  },
  playbook: {
    title: "Approve and ship the playbook",
    text: "It becomes the live playbook of this project and takes the place of the one before it. Your agent gets it in the field playbook of GET /v1/agent-config, and must add its text to the system prompt.",
  },
};

/** Where a candidate is on its way to the agent, and "Approve and ship". */
export function ShipCandidate({
  projectId,
  ship,
  allowed,
}: {
  projectId: string;
  ship: ShipView;
  /** False in a support session, which changes nothing. */
  allowed: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const about = ABOUT[ship.kind];

  const approve = () =>
    startTransition(async () => {
      setProblem(null);
      const answer = await shipHarnessCandidateAction({
        projectId,
        candidateId: ship.candidateId,
      }).catch(() => ({ ok: false as const, message: "Nothing was shipped. Try again." }));
      if (!answer.ok) return setProblem(answer.message);
      startTransition(() => {
        setOpen(false);
        router.refresh();
      });
    });

  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2 text-ui text-fg-muted"
      data-ship={ship.state}
    >
      {ship.shippedAt ? (
        <StatusDot
          tone={ship.state === "live" ? "success" : "neutral"}
          label={`${ship.state === "live" ? "Live" : "Not live now"}: version ${ship.version}, shipped ${formatTimestamp(ship.shippedAt)}`}
        />
      ) : null}
      {ship.reason ? <span>{ship.reason}</span> : null}
      {ship.canShip && allowed ? (
        <Button variant="primary" onClick={() => setOpen(true)}>
          {ship.shippedAt ? "Ship again" : "Approve and ship"}
        </Button>
      ) : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={about.title}
          description={about.text}
          className="w-[min(34rem,calc(100vw-2rem))]"
          footer={
            <>
              <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
              <Button variant="primary" onClick={approve} loading={pending}>
                Approve and ship
              </Button>
            </>
          }
        >
          {problem ? (
            <Callout tone="danger" title="Not shipped">
              {problem}
            </Callout>
          ) : null}
          <p className="text-ui text-fg">Did you read the full text and the regressed cases?</p>
        </DialogContent>
      </Dialog>
    </div>
  );
}
