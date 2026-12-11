"use client";

import { Button } from "@ratel/design-system/button";
import { Input } from "@ratel/design-system/input";
import { Select } from "@ratel/design-system/select";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { evalsApi, send } from "@/components/console/evals/request";
import {
  FIRST_EVAL_TRACES,
  type FirstEvalSetup,
  firstEvalBody,
} from "@/lib/console/onboarding/flow/first-eval";
import type { FormContext } from "@/lib/views/evals/eval-form";

const LINK_CLASS =
  "text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg";

/**
 * The evals step done in place: the sandbox runs on the last traces, scored by one scorer, with
 * the evals page's own routes (create the eval, then start its run); then the flow goes on.
 * Without a ready sandbox or a scorer a trial can run, it says which step comes first.
 */
export function EvalPicker({
  projectId,
  nextHref,
  ctx,
  setup,
  sandboxHref,
  scorerHref,
}: {
  projectId: string;
  nextHref: string;
  ctx: FormContext;
  setup: FirstEvalSetup;
  sandboxHref: string;
  scorerHref: string;
}) {
  if (setup.kind === "no_sandbox") {
    return (
      <p className="text-ui text-fg-muted">
        An eval runs your agent's sandbox. Push one in the{" "}
        <Link href={sandboxHref} className={LINK_CLASS}>
          sandbox step
        </Link>{" "}
        first.
      </p>
    );
  }
  if (setup.kind === "no_scorer") {
    return (
      <p className="text-ui text-fg-muted">
        An eval needs a scorer. Add one in the{" "}
        <Link href={scorerHref} className={LINK_CLASS}>
          scorer step
        </Link>{" "}
        first.
      </p>
    );
  }
  return <EvalForm projectId={projectId} nextHref={nextHref} ctx={ctx} setup={setup} />;
}

function EvalForm({
  projectId,
  nextHref,
  ctx,
  setup,
}: {
  projectId: string;
  nextHref: string;
  ctx: FormContext;
  setup: Extract<FirstEvalSetup, { kind: "ready" }>;
}) {
  const router = useRouter();
  const [sandbox, setSandbox] = useState(setup.sandboxes[0] ?? "");
  const [scorer, setScorer] = useState(setup.scorers[0]?.key ?? "");
  const [traces, setTraces] = useState(String(FIRST_EVAL_TRACES));
  const [problem, setProblem] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [madeEvalId, setMadeEvalId] = useState<string | null>(null);

  async function run() {
    const made = firstEvalBody(ctx, { sandbox, scorer, traces });
    if (!made.ok) return setProblem(made.message);
    setProblem(null);
    setRunning(true);
    let moved = false;
    try {
      // An eval made by an earlier try whose run did not start is run again, not made twice.
      let id = madeEvalId;
      if (!id) {
        const created = await send<{ evalId: string }>(
          "POST",
          `${evalsApi(projectId)}/definitions`,
          made.body,
        );
        if (!created.ok) return setProblem(created.message);
        id = created.data.evalId;
        setMadeEvalId(id);
      }
      const started = await send("POST", `${evalsApi(projectId)}/definitions/${id}/runs`, {});
      if (!started.ok) return setProblem(started.message);
      router.push(nextHref);
      moved = true;
    } finally {
      // Kept on after a success: the button stays off until the next step replaces the card.
      if (!moved) setRunning(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <fieldset
        className="flex flex-wrap items-center gap-x-2 gap-y-3 text-ui text-fg-muted"
        disabled={running}
      >
        <legend className="sr-only">First eval</legend>
        <span>Run</span>
        {setup.sandboxes.length > 1 ? (
          <Select
            aria-label="Sandbox"
            className="w-44"
            options={setup.sandboxes.map((name) => ({ value: name, label: name }))}
            value={sandbox}
            onValueChange={setSandbox}
          />
        ) : (
          <span className="font-medium text-fg">{sandbox}</span>
        )}
        <span>on the last</span>
        <Input
          aria-label="Traces"
          className="w-16 tabular-nums"
          inputMode="numeric"
          autoComplete="off"
          data-1p-ignore
          value={traces}
          onChange={(event) => setTraces(event.currentTarget.value)}
        />
        <span>traces, scored by</span>
        <Select
          aria-label="Scorer"
          className="w-52"
          options={setup.scorers.map(({ key, name }) => ({ value: key, label: name }))}
          value={scorer}
          onValueChange={setScorer}
        />
      </fieldset>
      {problem ? (
        <p role="alert" className="text-ui text-danger">
          {problem}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-4">
        <Button variant="primary" loading={running} onClick={run}>
          Run eval
        </Button>
      </div>
    </div>
  );
}
