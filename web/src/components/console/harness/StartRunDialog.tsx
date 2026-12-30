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
import type { CandidateKind } from "@/lib/views/harness/types";

/** The choice of an agent whose prompt is not in the Catalog. */
const IN_CODE = "in-code";

const PARTS = [
  { value: "prompt", label: "The prompt" },
  { value: "playbook", label: "The playbook" },
] as const;

const TITLES: Record<CandidateKind, string> = {
  prompt: "Improve the prompt",
  playbook: "Improve the playbook",
};

const WHAT: Record<CandidateKind, string> = {
  prompt:
    "It changes a few lines of the prompt. The live playbook stays as it is, so the result shows what the new prompt adds on top of it.",
  playbook:
    "It adds lessons that go after the prompt. The live prompt stays as it is, so the result shows what the lessons add on top of it.",
};

/**
 * Starts a run for one part. At the result of a part, the part is known. In the header `part` is
 * absent and the dialog asks: nothing is chosen for the person.
 */
export function StartRunDialog({
  projectId,
  part: fixedPart,
  label,
  primary = false,
  prompts,
  cost,
}: {
  projectId: string;
  part?: CandidateKind;
  /** The text of the button. Default: the title. */
  label?: string;
  /** It is the one act of the page: no run trained the part yet. */
  primary?: boolean;
  prompts: ReadonlyArray<{ id: string; name: string }>;
  /** What a run costs at most, in words, or that it is not known. */
  cost: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [part, setPart] = useState<CandidateKind | null>(fixedPart ?? null);
  const [prompt, setPrompt] = useState(prompts[0]?.id ?? IN_CODE);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const start = () =>
    startTransition(async () => {
      if (!part) return;
      setProblem(null);
      const answer = await startHarnessRunAction({
        projectId,
        part,
        promptId: prompt === IN_CODE ? null : prompt,
      }).catch(() => ({ ok: false as const, message: "The run did not start. Try again." }));
      if (!answer.ok) return setProblem(answer.message);
      startTransition(() => {
        setOpen(false);
        router.push(harnessRunHref(projectId, answer.runId));
      });
    });

  const title = fixedPart ? TITLES[fixedPart] : "Start a run";
  return (
    <>
      <Button variant={primary ? "primary" : "secondary"} onClick={() => setOpen(true)}>
        {label ?? title}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={title}
          description="It learns from the traces that no earlier run read, then scores the result on cases that it did not learn from. It publishes nothing."
          className="w-[min(34rem,calc(100vw-2rem))]"
          footer={
            <>
              <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
              <Button variant="primary" onClick={start} loading={pending} disabled={!part}>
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
          {fixedPart ? null : (
            <Field label="What do you want to improve?">
              {(control) => (
                <Select
                  id={control.id}
                  value={part ?? ""}
                  onValueChange={(value) => setPart(value as CandidateKind)}
                  placeholder="Choose a part"
                  options={PARTS}
                />
              )}
            </Field>
          )}
          <Field label={part === "playbook" ? "Prompt that the lessons go after" : "Prompt"}>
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
          {part ? <p className="text-xs text-fg-subtle">{WHAT[part]}</p> : null}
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
