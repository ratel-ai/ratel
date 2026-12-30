import { CodeBlock } from "@ratel/design-system/code";
import { Disclosure } from "@ratel/design-system/disclosure";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { formatPercent, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { ArmView, RunPageModel } from "@/lib/views/harness/page-model";
import { CaseList } from "./CaseList";
import { playbookSnippets } from "./playbook-snippets";

/** What a person opens to check the result. Each part is closed. */
export function RunDetails({ model, configUrl }: { model: RunPageModel; configUrl: string }) {
  const { arms, gain, playbook } = model;
  const scored = arms?.filter(({ state }) => state === "scored") ?? [];
  return (
    <div className="flex flex-col gap-1" data-details="">
      {playbook ? (
        <Disclosure title="Read the playbook in your agent">
          <div className="flex flex-col gap-3 pb-4">
            <p className="max-w-3xl text-ui text-fg-muted">
              The code adds the live playbook to the system prompt. With no live playbook, the
              prompt stays as it is. Put a key of this project in RATEL_API_KEY.
            </p>
            <CodeBlock samples={playbookSnippets(configUrl)} />
          </div>
        </Disclosure>
      ) : null}
      {scored.length > 0 ? (
        <Disclosure title="How the test ran" hint={whoScored(model)}>
          <div className="flex max-w-3xl flex-col gap-4 pb-4 text-ui text-fg-muted">
            <p>
              Both ran the same {model.cases ? `${model.cases.test} test cases` : "test cases"}. The
              method did not see them while it learned.
            </p>
            <StandIn model={model} />
            {scored.map((arm) => (
              <Interval key={arm.arm} arm={arm} />
            ))}
          </div>
        </Disclosure>
      ) : null}
      {gain && gain.after.better.length + gain.after.worse.length > 0 ? (
        <Disclosure
          title="All changed cases"
          hint={`${gain.after.worse.length} worse, ${gain.after.better.length} better`}
        >
          <div className="grid gap-6 pb-4 md:grid-cols-2">
            <Changed title="Worse" cases={gain.after.worse} />
            <Changed title="Better" cases={gain.after.better} />
          </div>
        </Disclosure>
      ) : null}
      <Disclosure title="About this run" hint={model.state.label}>
        <About model={model} />
      </Disclosure>
    </div>
  );
}

function whoScored({ evaluator, standIn }: RunPageModel): string | undefined {
  if (standIn) return "Scored by a stand-in agent";
  return evaluator === "sandbox" ? "Scored on your own agent" : undefined;
}

/** Who made the scores, when it was not the project's own agent, and how far to trust them. */
function StandIn({ model: { standIn } }: { model: RunPageModel }) {
  if (!standIn) return null;
  const { summary, oneStep, warnings } = standIn;
  return (
    <div className="flex flex-col gap-2">
      <p>A stand-in agent made the scores, not your own agent.</p>
      <p data-fidelity="">{summary}</p>
      {oneStep ? <p data-one-step="">{oneStep.text}</p> : null}
      {warnings.map((warning) => (
        <p key={warning}>{warning}</p>
      ))}
    </div>
  );
}

/** Where the true pass rate can be: the bar is the 95% interval, the line in it the measured rate. */
function Interval({ arm }: { arm: ArmView }) {
  const { title, passRate, interval, invalid, evalRunHref } = arm;
  return (
    <div className="flex flex-col gap-1.5" data-interval="">
      <p className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="font-medium text-fg">{title}</span>
        {evalRunHref ? (
          <Link
            href={evalRunHref}
            className="inline-flex items-center gap-1 rounded-md text-xs outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
          >
            See each answer
            <ArrowUpRight aria-hidden className="size-3" />
          </Link>
        ) : null}
      </p>
      {interval ? (
        <>
          <div aria-hidden className="relative h-1.5 rounded-full bg-selected">
            <div
              className="absolute inset-y-0 rounded-full bg-fg-faint"
              style={{
                left: `${interval.low * 100}%`,
                width: `${(interval.high - interval.low) * 100}%`,
              }}
            />
            <div
              className="absolute -inset-y-0.5 w-0.5 bg-fg"
              style={{ left: `${(passRate ?? 0) * 100}%` }}
            />
          </div>
          <p className="text-xs text-fg-subtle tabular-nums">
            {formatPercent(passRate)} passed. 95% interval: {formatPercent(interval.low)} to{" "}
            {formatPercent(interval.high)}
          </p>
        </>
      ) : null}
      {invalid > 0 ? (
        <p className="text-xs text-fg-subtle">
          {invalid} more could not be scored and {invalid === 1 ? "is" : "are"} not in the rate.
        </p>
      ) : null}
    </div>
  );
}

function Changed({ title, cases }: { title: string; cases: ArmView["better"] }) {
  return (
    <section className="flex min-w-0 flex-col gap-2" data-cases={title.toLowerCase()}>
      <h3 className="text-ui font-medium text-fg">
        {title} ({cases.length})
      </h3>
      {cases.length > 0 ? (
        <CaseList cases={cases} />
      ) : (
        <p className="text-ui text-fg-subtle">No case</p>
      )}
    </section>
  );
}

function About({ model }: { model: RunPageModel }) {
  const { cases, agentAnswers, notes } = model;
  return (
    <ul className="flex max-w-3xl list-disc flex-col gap-1 pb-4 pl-4 text-ui text-fg-muted">
      <li>Method: {model.method}</li>
      <li>
        Started {formatTimestamp(model.createdAt)}
        {model.finishedAt ? `, ended ${formatTimestamp(model.finishedAt)}` : null}
      </li>
      {cases ? (
        <li>
          {cases.train} cases to learn, {cases.validation} to validate, {cases.test} to test
        </li>
      ) : null}
      <li data-agent-answers="">
        Agent answers: {agentAnswers.training} to learn, {agentAnswers.test} to test
      </li>
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  );
}
