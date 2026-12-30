"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Dialog, DialogClose, DialogContent } from "@ratel/design-system/dialog";
import { Callout } from "@ratel/design-system/states";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import {
  markHarnessLiveAction,
  shipHarnessCandidateAction,
  takeBackHarnessTextAction,
  withdrawHarnessPlaybookAction,
} from "@/app/(console)/project/[projectId]/improvement/harness/actions";
import { formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { ShipView } from "@/lib/views/harness/page-model";
import type { ShipCandidateAnswer } from "@/lib/views/harness/ship-as-member";
import { CopyText } from "./CopyText";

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

const MARK = {
  open: "I put it live",
  confirm: "It is live",
  variant: "secondary" as const,
  title: "Say that this text is live",
  text: "Ratel sees a copied text by itself when your traces hold the system prompt. When they do not, tell it here. It then compares live quality before and after, and the next round starts from this text.",
  question: "Is this text live in your agent now?",
  failed: { title: "Not kept", message: "Ratel did not keep it. Try again." },
};

const NOT_BACK = { title: "Not changed", message: "Nothing was changed. Try again." };
const BACK = {
  prompt: {
    open: "Put the version before back",
    confirm: "Put it back",
    title: "Put the prompt from before back",
    text: "The text from before becomes the live version of this Catalog prompt again, as a new version. The history keeps both. An agent that reads the prompt from Ratel uses it on its next read.",
    question: "Do you want your live agent to use the text from before?",
    failed: NOT_BACK,
  },
  playbook: {
    open: "Put the version before back",
    confirm: "Put it back",
    title: "Put the playbook from before back",
    text: "The playbook from before becomes the live one again, as a new version. If there was none, your agent runs without lessons from its next read.",
    question: "Do you want your live agent to use the playbook from before?",
    failed: NOT_BACK,
  },
};
const BACK_BY_HAND = {
  open: "I put the old text back",
  confirm: "It is back",
  title: "Say that the old text is back",
  text: "Ratel cannot change the text in your code. Copy the text from before into your agent first. Ratel then keeps the cases that got worse, and the next round must pass them.",
  question: "Does your agent use the text from before again?",
  failed: NOT_BACK,
};

function copiedText({ how, match, since, until }: NonNullable<ShipView["live"]>): string {
  const from =
    how === "marked"
      ? "a person said so"
      : match === "close"
        ? "seen in your traces with small edits"
        : "seen in your traces";
  return `${until ? "Not live now" : "Live"}: copied text, ${from}, since ${formatTimestamp(since)}${until ? `, ended ${formatTimestamp(until)}` : ""}`;
}

/** Where a candidate is on its way to the agent, with the acts of a person: ship, "I put it live", go back. */
export function ShipCandidate({
  projectId,
  ship,
  allowed,
  proven,
  newRun,
  before,
  isWorse,
}: {
  projectId: string;
  ship: ShipView;
  /** False in a support session, which changes nothing. */
  allowed: boolean;
  /** Whether the test proves a gain. Without it, the question says so. */
  proven: boolean;
  /** Starts a run of the same part, for a candidate that is out of date. */
  newRun: ReactNode;
  /** The text that the candidate took the place of. Empty: there was none. */
  before: string;
  /** Whether live quality is worse with it. */
  isWorse: boolean;
}) {
  const input = { projectId, candidateId: ship.candidateId };
  const live = ship.state === "live";
  const isCopied = ship.live !== null && ship.live.how !== "shipped";
  return (
    <div className="contents text-ui text-fg-muted" data-ship={ship.state}>
      {live && isWorse ? (
        <Callout tone="danger" title="Live quality is worse with this text" className="w-full">
          {isCopied
            ? "Copy the text from before into your agent, then tell Ratel that it is back."
            : "Put the version before back, or keep this one. Ratel changes nothing by itself."}
        </Callout>
      ) : null}
      {ship.live && isCopied ? (
        <StatusDot tone={live ? "success" : "neutral"} label={copiedText(ship.live)} />
      ) : ship.shippedAt ? (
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
          variant="secondary"
          {...ABOUT[ship.kind]}
          question={`${proven ? "" : "The test does not prove that this is better. "}Did you read the full text and the cases that got worse?`}
          failed={{ title: "Not shipped", message: "Nothing was shipped. Try again." }}
          act={() => shipHarnessCandidateAction(input)}
        />
      ) : null}
      {ship.canMark && allowed ? (
        <Confirm {...MARK} act={() => markHarnessLiveAction(input)} />
      ) : null}
      {live && isCopied && before ? (
        <CopyText
          text={before}
          label="Copy the text from before"
          variant={isWorse ? "primary" : "secondary"}
        />
      ) : null}
      {live && allowed ? (
        <Confirm
          {...(isCopied ? BACK_BY_HAND : BACK[ship.kind])}
          variant={isWorse && !isCopied ? "primary" : "secondary"}
          act={() => takeBackHarnessTextAction(input)}
        />
      ) : null}
      {live && !isCopied && ship.kind === "playbook" && allowed ? (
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
