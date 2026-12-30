"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Dialog, DialogClose, DialogContent } from "@ratel/design-system/dialog";
import { Callout } from "@ratel/design-system/states";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import {
  shipHarnessCandidateAction,
  withdrawHarnessPlaybookAction,
} from "@/app/(console)/project/[projectId]/improvement/harness/actions";
import { formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { ShipView } from "@/lib/views/harness/page-model";
import type { ShipCandidateAnswer } from "@/lib/views/harness/ship-as-member";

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

/** Where a candidate is on its way to the agent, with "Approve and ship" and "Withdraw". */
export function ShipCandidate({
  projectId,
  ship,
  allowed,
  proven,
  newRun,
}: {
  projectId: string;
  ship: ShipView;
  /** False in a support session, which changes nothing. */
  allowed: boolean;
  /** Whether the test proves a gain. Without it, the button is not the main act of the page. */
  proven: boolean;
  /** Starts a run of the same part, for a candidate that is out of date. */
  newRun: ReactNode;
}) {
  const input = { projectId, candidateId: ship.candidateId };
  const live = ship.state === "live";
  return (
    <div className="contents text-ui text-fg-muted" data-ship={ship.state}>
      {ship.shippedAt ? (
        <StatusDot
          tone={live ? "success" : "neutral"}
          label={`${live ? "Live" : "Not live now"}: version ${ship.version}, shipped ${formatTimestamp(ship.shippedAt)}${ship.endedAt ? `, ended ${formatTimestamp(ship.endedAt)}` : ""}`}
        />
      ) : null}
      {ship.reason ? <p className="w-full">{ship.reason}</p> : null}
      {ship.reason && ship.changed && allowed ? newRun : null}
      {ship.canShip && allowed ? (
        <Confirm
          open={ship.shippedAt ? "Ship again" : "Approve and ship"}
          confirm="Approve and ship"
          variant={proven ? "primary" : "secondary"}
          {...ABOUT[ship.kind]}
          question={`${proven ? "" : "The test does not prove that this is better. "}Did you read the full text and the cases that got worse?`}
          failed={{ title: "Not shipped", message: "Nothing was shipped. Try again." }}
          act={() => shipHarnessCandidateAction(input)}
        />
      ) : null}
      {live && ship.kind === "playbook" && allowed ? (
        <Confirm
          open="Withdraw"
          confirm="Withdraw"
          variant="secondary"
          title="Withdraw the playbook"
          text="The project then has no live playbook. An agent that reads it from GET /v1/agent-config runs without these lessons from its next read. You can ship the playbook again."
          question="Do you want to take the playbook back from your live agent?"
          failed={{ title: "Not withdrawn", message: "The playbook is still live. Try again." }}
          act={() => withdrawHarnessPlaybookAction(input)}
        />
      ) : null}
    </div>
  );
}

/** A button that asks before it changes what the live agent reads. */
function Confirm({
  open: label,
  confirm,
  variant,
  title,
  text,
  question,
  failed,
  act,
}: {
  open: string;
  confirm: string;
  variant: "primary" | "secondary";
  title: string;
  text: string;
  question: string;
  failed: { title: string; message: string };
  act: () => Promise<ShipCandidateAnswer>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const run = () =>
    startTransition(async () => {
      setProblem(null);
      const answer = await act().catch(() => ({ ok: false as const, message: failed.message }));
      if (!answer.ok) return setProblem(answer.message);
      startTransition(() => {
        setOpen(false);
        router.refresh();
      });
    });

  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={title}
          description={text}
          className="w-[min(34rem,calc(100vw-2rem))]"
          footer={
            <>
              <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
              <Button variant="primary" onClick={run} loading={pending}>
                {confirm}
              </Button>
            </>
          }
        >
          {problem ? (
            <Callout tone="danger" title={failed.title}>
              {problem}
            </Callout>
          ) : null}
          <p className="text-ui text-fg">{question}</p>
        </DialogContent>
      </Dialog>
    </>
  );
}
