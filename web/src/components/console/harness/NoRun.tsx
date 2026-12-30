import { Callout, EmptyState } from "@ratel/design-system/states";
import { FlaskConical } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { FirstTraceLink } from "@/components/console/settings/ApiKeyCta";
import type { CandidateKind } from "@/lib/views/harness/types";

const LINK =
  "rounded-md text-ui font-medium text-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus";

const NO_RUN: Record<CandidateKind, { title: string; text: string }> = {
  prompt: {
    title: "No run has trained the system prompt yet",
    text: "A run reads the newest tasks of your agent, changes a few lines of the prompt, and tests the best version against yours on tasks that it did not read. You see both answers of each test. It publishes nothing.",
  },
  playbook: {
    title: "No run has trained the playbook yet",
    text: "A run reads the newest tasks of your agent and writes short lessons that go after your system prompt. It tests your agent with and without them on tasks that it did not read. You see both answers of each test. It publishes nothing.",
  },
};

/** The page of a part that no run trained: why, and the next step. */
export function NoRun({
  part,
  hasTraces,
  blocked,
  playbookHref,
  start,
}: {
  part: CandidateKind;
  hasTraces: boolean;
  /** Why no run can rewrite the prompt. */
  blocked: string | null;
  playbookHref: string;
  /** The button that starts a run. Null: this person cannot start one. */
  start: ReactNode;
}) {
  if (!hasTraces) {
    return (
      <EmptyState
        icon={FlaskConical}
        title="No traces yet"
        description="Harness learns from the traces of your agent. Send some, and then you can start a run here."
        action={<FirstTraceLink className={LINK} />}
      />
    );
  }
  if (part === "prompt" && blocked) return <PromptBlocked why={blocked} href={playbookHref} />;
  const { title, text } = NO_RUN[part];
  return <EmptyState icon={FlaskConical} title={title} description={text} action={start} />;
}

/** The prompt of the agent is not one that Ratel can rewrite, but the playbook is open to it. */
export function PromptBlocked({ why, href }: { why: string; href: string }) {
  return (
    <Callout
      title="Ratel has no system prompt to train"
      action={
        <Link href={href} className={LINK}>
          Open the playbook
        </Link>
      }
    >
      {why}
    </Callout>
  );
}
