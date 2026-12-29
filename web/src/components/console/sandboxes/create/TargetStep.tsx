"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { SearchInput } from "@ratel/design-system/filter-bar";
import { EmptyState } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { Bot, ChevronRight, FolderGit2, Server } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useId, useState, useTransition } from "react";
import { redetectCodeAgentsAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import {
  targetHref,
  type WizardChoices,
  wizardHref,
  type wizardTrail,
} from "@/lib/console/sandboxes/create-wizard";
import { foundLine, TARGET_STEP_WORDS as WORDS } from "@/lib/console/sandboxes/entry-words";
import {
  type EvalTarget,
  filterTargets,
  type TargetRepository,
  type TargetState,
} from "@/lib/views/eval-targets/targets";
import { WizardFrame } from "./WizardFrame";

/** How often the page asks again while Ratel reads the repository. */
const POLL_MS = 5000;
/** Past this, a detection that found nothing has finished with nothing. */
const DETECTION_MS = 10 * 60_000;
/** A longer list gets a search. */
const SEARCH_FROM = 6;

const TONES: Record<TargetState, "success" | "neutral" | "warning"> = {
  ready: "success",
  needs_setup: "neutral",
  cannot_run: "warning",
};

/**
 * Step 1: each MCP server and each agent that Ratel found, in two groups. The servers come first: a
 * project has few of them, and a long list of agents would hide them. A row opens what comes next.
 * With `choices.repo` it shows that repository only: while Ratel reads it (`since`), the step
 * waits, and a repository with nothing names the ones that have something.
 */
export function TargetStep({
  projectId,
  trail,
  choices,
  targets,
  repositories,
  githubReady,
  other,
  canWrite,
}: {
  projectId: string;
  trail: ReturnType<typeof wizardTrail>;
  choices: WizardChoices;
  targets: readonly EvalTarget[];
  repositories: readonly TargetRepository[];
  /** This install has a GitHub App, so a person can add a repository. */
  githubReady: boolean;
  /** The way out for a person whose agent is not in the list. */
  other: ReactNode;
  canWrite: boolean;
}) {
  const [search, setSearch] = useState("");
  const { goal, repo } = choices;
  const repository = repositories.find(({ repositoryId }) => repositoryId === repo) ?? null;
  const all = repository
    ? targets.filter(({ repositoryId }) => repositoryId === repository.repositoryId)
    : targets;
  const shown = filterTargets(all, search);
  const finding = useFinding(choices, repository, repositories, all.length);
  const addRepository = githubReady ? (
    <Link
      href={wizardHref(projectId, "repository", { goal })}
      // With nothing in the list, this is the way on.
      className={buttonVariants({ variant: targets.length === 0 ? "primary" : "secondary" })}
    >
      <FolderGit2 aria-hidden />
      {WORDS.addRepository}
    </Link>
  ) : (
    <Link
      href={`/project/${projectId}/settings/repositories`}
      className={buttonVariants({ variant: targets.length === 0 ? "primary" : "secondary" })}
    >
      Set up GitHub
    </Link>
  );

  if (finding !== null) {
    return (
      <WizardFrame
        trail={trail}
        title={`Ratel reads ${repository?.repository ?? "your repositories"}`}
        line="You can leave this page and come back."
        footer={
          <>
            {repository ? null : addRepository}
            {other}
          </>
        }
      >
        <p role="status" className="flex items-center gap-3 text-ui text-fg-muted">
          <DotLoader size="sm" />
          <span className="tabular-nums">{elapsed(finding)}</span>
        </p>
      </WizardFrame>
    );
  }
  if (all.length === 0) {
    return (
      <NothingFound
        projectId={projectId}
        trail={trail}
        choices={choices}
        repository={repository}
        repositories={repositories}
        githubReady={githubReady}
        addRepository={addRepository}
        other={other}
        canWrite={canWrite}
      />
    );
  }
  const group = (title: string, kind: EvalTarget["kind"]) => (
    <TargetGroup
      title={title}
      targets={shown.filter((target) => target.kind === kind)}
      hrefOf={(target) => targetHref(projectId, target, goal)}
    />
  );
  return (
    <WizardFrame
      trail={trail}
      title={WORDS.title}
      line={
        repository ? (
          <>
            What Ratel found in <span translate="no">{repository.repository}</span>.{" "}
            <Link href={wizardHref(projectId, "agent", { goal })} className="underline">
              Show all repositories
            </Link>
          </>
        ) : (
          WORDS.line
        )
      }
      footer={other}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        {all.length >= SEARCH_FROM ? (
          <SearchInput
            value={search}
            onValueChange={setSearch}
            placeholder="Search by name or repository"
            label="Search MCP servers and agents"
          />
        ) : (
          <span />
        )}
        {addRepository}
      </div>
      {group("MCP servers", "mcp_server")}
      {group("Agents", "agent")}
      {shown.length === 0 ? (
        <p role="status" className="text-ui text-fg-muted">
          Nothing matches. Change the search, or add the repository of your agent.
        </p>
      ) : null}
    </WizardFrame>
  );
}

function TargetGroup({
  title,
  targets,
  hrefOf,
}: {
  title: string;
  targets: readonly EvalTarget[];
  hrefOf: (target: EvalTarget) => string;
}) {
  const id = useId();
  if (targets.length === 0) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-ui font-medium text-fg">
        {title} <span className="text-fg-subtle tabular-nums">{targets.length}</span>
      </h3>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {targets.map((target) => (
          <li key={target.id}>
            <Link
              href={hrefOf(target)}
              className="flex items-center gap-3 px-4 py-3 outline-none transition-colors duration-120 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
            >
              <span className="shrink-0 text-fg-subtle [&_svg]:size-4">
                {target.kind === "agent" ? (
                  <Bot aria-hidden strokeWidth={1.5} />
                ) : (
                  <Server aria-hidden strokeWidth={1.5} />
                )}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span translate="no" className="truncate text-ui font-medium text-fg">
                  {target.name}
                </span>
                <span translate="no" className="truncate text-xs text-fg-subtle">
                  {target.codeName ? `${target.codeName} in the code · ` : ""}
                  {target.repository} · {target.place}
                </span>
                {target.reason ? (
                  <span className="text-xs text-fg-muted">{target.reason}</span>
                ) : null}
              </span>
              <Badge tone={TONES[target.state]}>{WORDS.states[target.state]}</Badge>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-subtle" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** No target here: the repositories that have some, then the ways to get one. */
function NothingFound({
  projectId,
  trail,
  choices: { goal },
  repository,
  repositories,
  githubReady,
  addRepository,
  other,
  canWrite,
}: {
  projectId: string;
  trail: ReturnType<typeof wizardTrail>;
  choices: WizardChoices;
  repository: TargetRepository | null;
  repositories: readonly TargetRepository[];
  githubReady: boolean;
  addRepository: ReactNode;
  other: ReactNode;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const withTargets = repositories.filter(({ agents, servers }) => agents + servers > 0);

  function readAgain(repo: number) {
    // Loading until the next page is on screen.
    startTransition(async () => {
      // An action that throws (the network, an outage) must not reach the error boundary: a
      // transition shows its error there.
      const result = await redetectCodeAgentsAction(projectId, repo).catch(() => ({
        ok: false as const,
        error: "Try again in a moment.",
      }));
      if (!result.ok) {
        toast({ title: "Couldn't read the code", description: result.error, tone: "danger" });
        return;
      }
      startTransition(() =>
        router.push(wizardHref(projectId, "agent", { goal, repo, since: Date.now() })),
      );
    });
  }

  if (!repository) {
    return (
      <WizardFrame trail={trail} title={WORDS.title} footer={other}>
        <EmptyState
          icon={FolderGit2}
          title="Ratel found no agent and no MCP server yet"
          description={emptyLine(repositories, githubReady)}
          action={addRepository}
        />
      </WizardFrame>
    );
  }
  return (
    <WizardFrame
      trail={trail}
      title={`Nothing found in ${repository.repository}`}
      line={
        repository.reading === "done"
          ? "Ratel read the default branch, and found no agent and no MCP server."
          : "Ratel did not finish reading the code of this repository."
      }
      footer={
        <>
          {addRepository}
          <Button
            disabled={!canWrite}
            loading={busy}
            onClick={() => readAgain(repository.repositoryId)}
          >
            Read the code again
          </Button>
        </>
      }
    >
      {withTargets.length > 0 ? (
        <section aria-label="Repositories with results" className="flex flex-col gap-2">
          <p className="text-ui text-fg">These repositories have results:</p>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {withTargets.map((one) => (
              <li key={one.repositoryId}>
                <Link
                  href={wizardHref(projectId, "agent", { goal, repo: one.repositoryId })}
                  className="flex items-center gap-3 px-4 py-3 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span translate="no" className="truncate text-ui font-medium text-fg">
                      {one.repository}
                    </span>
                    <span className="text-xs text-fg-subtle">{foundLine(one)}</span>
                  </span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-subtle" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </WizardFrame>
  );
}

function emptyLine(repositories: readonly TargetRepository[], githubReady: boolean): string {
  if (repositories.length === 0) {
    return githubReady
      ? "Add the repository that holds your agent or your MCP server. Ratel reads its code."
      : "This install has no GitHub App yet, so Ratel cannot read your code. An admin creates it in Settings › Repositories.";
  }
  const names = (reading: boolean) =>
    repositories.flatMap((one) => ((one.reading === "done") === reading ? one.repository : []));
  const [read, unread] = [names(true), names(false)];
  return [
    read.length > 0 ? `Ratel looked in ${read.join(", ")}.` : null,
    unread.length > 0 ? `It did not finish reading ${unread.join(", ")}.` : null,
  ]
    .filter((line) => line !== null)
    .join(" ");
}

/**
 * How long Ratel has read the repository, or null when the step does not wait. While an empty list
 * can still fill, the page asks again.
 */
function useFinding(
  { since }: WizardChoices,
  repository: TargetRepository | null,
  repositories: readonly TargetRepository[],
  found: number,
): number | null {
  const router = useRouter();
  const [opened] = useState(() => Date.now());
  const [now, setNow] = useState(opened);
  const start = since ?? opened;
  const read = repository ? [repository] : repositories;
  const waiting =
    found === 0 && now - start < DETECTION_MS && read.some(({ reading }) => reading === "running");
  useEffect(() => {
    if (!waiting) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => router.refresh(), POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [waiting, router]);
  return waiting ? now - start : null;
}

/** "1:05": minutes and seconds. */
function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
