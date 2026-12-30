"use client";

import { Button } from "@ratel/design-system/button";
import { Dialog, DialogClose, DialogContent } from "@ratel/design-system/dialog";
import { Field } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import { Callout } from "@ratel/design-system/states";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { startHarnessRunAction } from "@/app/(console)/project/[projectId]/improvement/harness/actions";
import { harnessRunHref } from "@/lib/views/harness/paths";

/** The choice of an agent whose prompt is not in the Catalog. */
const IN_CODE = "in-code";

/** "Start a run": the prompt to improve. The run picks its method, and says when it cannot go on. */
export function StartRunDialog({
  projectId,
  prompts,
  cost,
}: {
  projectId: string;
  prompts: ReadonlyArray<{ id: string; name: string }>;
  /** What a run costs at most, in words, or that it is not known. */
  cost: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState(prompts[0]?.id ?? IN_CODE);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const start = () =>
    startTransition(async () => {
      setProblem(null);
      const answer = await startHarnessRunAction({
        projectId,
        promptId: prompt === IN_CODE ? null : prompt,
      }).catch(() => ({ ok: false as const, message: "The run did not start. Try again." }));
      if (!answer.ok) return setProblem(answer.message);
      startTransition(() => {
        setOpen(false);
        router.push(harnessRunHref(projectId, answer.runId));
      });
    });

  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        Start a run
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title="Start a run"
          description="It learns from your newest traces, then scores the result on cases that it did not learn from. It publishes nothing."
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
          <Field label="Prompt to improve">
            {(control) => (
              <Select
                id={control.id}
                value={prompt}
                onValueChange={setPrompt}
                options={[
                  ...prompts.map(({ id, name }) => ({ value: id, label: name })),
                  { value: IN_CODE, label: "The prompt is only in my agent's code" },
                ]}
              />
            )}
          </Field>
          <p className="text-xs text-fg-subtle">
            Ratel picks the method. With a prompt, in the Catalog or the same in most of your
            traces, it writes a better prompt. Without one, it builds a playbook: lessons that go
            after the prompt.
          </p>
          <p className="text-xs text-fg-muted" data-run-cost="">
            {cost}
          </p>
          <p className="text-xs text-fg-subtle">
            A run can take hours. It spends your daily model budget, and sandbox runs when your own
            agent does the test.
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}
