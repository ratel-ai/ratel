"use client";

import { Button } from "@ratel/design-system/button";
import { Dialog, DialogClose, DialogContent } from "@ratel/design-system/dialog";
import { Callout } from "@ratel/design-system/states";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { measureHarnessPartsAction } from "@/app/(console)/project/[projectId]/improvement/harness/actions";
import { useRefreshWhile } from "@/components/console/evals/use-refresh-while";

/** Reads the page again until the measurement ends. */
export function RefreshWhileMeasuring() {
  useRefreshWhile(true);
  return null;
}

/** What a measurement asks for at most, and what that costs. */
export function MeasureCost({ limit, cost }: { limit: string; cost: string }) {
  return (
    <>
      <p className="text-ui text-fg" data-measure-limit="">
        {limit}
      </p>
      <p className="text-xs text-fg-muted" data-measure-cost="">
        {cost}
      </p>
    </>
  );
}

/** Starts the measurement of what each part adds. It says first what it can cost. */
export function MeasureSharesDialog({
  projectId,
  again,
  limit,
  cost,
}: {
  projectId: string;
  /** There is a result already. */
  again: boolean;
  /** The agent answers that it needs at most, in words. */
  limit: string;
  /** What these answers cost at most, in words, or that it is not known. */
  cost: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const start = () =>
    startTransition(async () => {
      setProblem(null);
      const answer = await measureHarnessPartsAction({ projectId }).catch(() => ({
        ok: false as const,
        message: "The measurement did not start. Try again.",
      }));
      if (!answer.ok) return setProblem(answer.message);
      startTransition(() => {
        setOpen(false);
        router.refresh();
      });
    });
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        {again ? "Measure again" : "Measure what each part adds"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title="Measure what each part adds"
          description="It scores your agent from before Harness, with the new prompt, with the new playbook and with both, all on the same test cases. It trains nothing and publishes nothing."
          className="w-[min(34rem,calc(100vw-2rem))]"
          footer={
            <>
              <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
              <Button variant="primary" onClick={start} loading={pending}>
                Start
              </Button>
            </>
          }
        >
          {problem ? (
            <Callout tone="danger" title="Not started">
              {problem}
            </Callout>
          ) : null}
          <MeasureCost limit={limit} cost={cost} />
          <p className="text-xs text-fg-subtle">
            It spends your daily model budget, and sandbox runs when your own agent does the test.
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}
