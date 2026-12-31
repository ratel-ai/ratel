import type { Paper } from "@ratel/design-system/paper";
import { type ReactNode, Suspense } from "react";
import { ApiKeyCta } from "@/components/console/settings/ApiKeyCta";
import { setupCardId } from "@/lib/agents/cards/setup";
import { alertTarget, readWatchSignals } from "@/lib/agents/cards/setup-watch";
import { readFirstRun } from "@/lib/agents/cards/setup-wiring";
import { composition } from "@/lib/composition";
import { hasUsableApiKey } from "@/lib/console/has-api-key";
import { repositoriesToLink, slackOffer } from "@/lib/console/onboarding/flow/panels";
import { readRepeatedToolNote } from "@/lib/console/onboarding/flow/repeated-tool";
import { type Setup, type SetupStep, setupCount } from "@/lib/console/onboarding/plan/setup";
import { QUICKSTART_KEY_ENV } from "@/lib/console/onboarding/quickstart";
import type { ProjectScope } from "@/lib/console/scope/project-scope";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import type { EditionUi } from "@/lib/contracts/composition";
import type { OnboardingCardProps } from "@/lib/contracts/onboarding-plan";
import { apiUrl, BASE_URL } from "@/lib/platform/app-config";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { secretBoxConfigured } from "@/lib/platform/secret-box";
import { windowOptionsForPlan } from "@/lib/readings/trace-signals/view";
import { setupPaper } from "@/lib/views/home/card-paper";
import { readFirstData } from "@/lib/views/home/first-data";
import {
  gitHubAppReady,
  listProjectRepositories,
  repositoryLinkDeps,
} from "@/lib/views/repositories";
import { slackAppStatus } from "@/lib/views/slack/app";
import { getSlackConnection } from "@/lib/views/slack/store";
import { EditionCard } from "./EditionCard";
import { type FirstRun, FirstRunCard } from "./FirstRunCard";
import { GitHubCard, type GitHubSetup } from "./GitHubCard";
import { HelpPair } from "./HelpPair";
import { SetupCardFace, type SetupCardView } from "./SetupCardFrame";
import { TracesCard } from "./TracesCard";
import { WatchCard, type WatchSetup, type WatchTarget } from "./WatchCard";

/** A setup card as the Overview draws it, by its id in the member's list. */
export type SetupNode = {
  id: string;
  node: ReactNode;
  /** What shows of it while it comes up from the pile. */
  face: ReactNode;
  /** It has evidence, so it is as wide as the page. */
  wide: boolean;
  /** Of its message, and of its edge in the pile. */
  paper: Paper;
};

/**
 * The cards of the setup, drawn by the server: the one in front with its help card, and the ones
 * out of the count. The words of a card show at once; what it reads of the project (GitHub's
 * repositories, the signals to watch) comes in its own Suspense, with the same words around it.
 */
export async function setupNodes(scope: ProjectScope, setup: Setup): Promise<SetupNode[]> {
  const ui = await composition.ui?.();
  const front = setup.front && (await frontNode(scope, setup, setup.front, ui));
  return [
    ...(front ? [front] : []),
    ...setup.extras.map((step) => editionNode(scope, setup, step, ui)),
  ];
}

async function frontNode(
  scope: ProjectScope,
  setup: Setup,
  step: SetupStep,
  ui: EditionUi | undefined,
): Promise<SetupNode> {
  const card = viewOf(setup, step);
  const drawn = step.edition
    ? editionNode(scope, setup, step, ui)
    : await coreNode(scope, setup, step, card, ui);
  const { help } = setup;
  return help
    ? {
        ...drawn,
        node: (
          <HelpPair
            step={help.id}
            card={drawn.node}
            help={editionNode(scope, setup, help, ui, true).node}
          />
        ),
      }
    : drawn;
}

async function coreNode(
  scope: ProjectScope,
  setup: Setup,
  step: SetupStep,
  card: SetupCardView,
  ui: EditionUi | undefined,
): Promise<SetupNode> {
  const projectId = scope.project.id;
  const at = { projectId, card };
  const node = (node: ReactNode, wide = true) => nodeOf(card, node, wide);
  const end = {
    projectName: scope.project.name,
    last: !setup.unread && setup.cards.every(({ id, state }) => id === step.id || state !== "todo"),
  };
  switch (step.id) {
    case "github":
      return node(
        <Suspense fallback={<GitHubCard {...at} setup={null} />}>
          <GitHubLoaded scope={scope} card={card} />
        </Suspense>,
      );
    case "traces": {
      const [hasApiKey, first] = await Promise.all([
        hasUsableApiKey(projectId).catch(() => false),
        readFirstData(projectId).catch(() => null),
      ]);
      return node(
        <TracesCard
          {...at}
          setup={{
            projectName: scope.project.name,
            serviceName: scope.project.slug,
            ratelUrl: BASE_URL,
            ingestUrl: apiUrl("/traces"),
            // Something arrived, and this card still asks for a run: it was the test.
            tested: first?.arrived ?? false,
          }}
          helpLink={setup.help?.words.link ?? null}
          keyNote={<KeyNote projectId={projectId} hasApiKey={hasApiKey} />}
          importer={
            ui?.HealthImports ? (
              <Suspense fallback={null}>
                <Importer scope={scope} slot={ui.HealthImports} />
              </Suspense>
            ) : null
          }
        />,
      );
    }
    case "first_run": {
      const run = await loadOrFallback({
        operation: "onboarding_first_run",
        distinctId: `project:${projectId}`,
        fallback: null,
        load: () => readFirstRun(projectId),
      });
      const first: FirstRun | null = run && {
        run,
        note: run.run.incomplete
          ? null
          : await readRepeatedToolNote(projectId, run.run.traceId).catch(() => null),
      };
      return node(<FirstRunCard {...at} first={first} />, first !== null);
    }
    default:
      return node(
        <Suspense fallback={<WatchCard {...at} {...end} setup={null} />}>
          <WatchLoaded scope={scope} card={card} last={end.last} />
        </Suspense>,
      );
  }
}

function editionNode(
  { project, organization }: ProjectScope,
  setup: Setup,
  step: SetupStep,
  ui: EditionUi | undefined,
  help = false,
): SetupNode {
  const parts = ui?.OnboardingCards?.[step.id];
  const card = viewOf(setup, step);
  const props: OnboardingCardProps = {
    stepId: step.id,
    place: "cards",
    organization: { id: organization.id, slug: organization.slug },
    project: { id: project.id, name: project.name },
    hasRun: setup.hasRun,
  };
  return nodeOf(
    card,
    <EditionCard parts={parts} props={props} card={card} help={help} />,
    Boolean(parts?.Evidence),
  );
}

function nodeOf(card: SetupCardView, node: ReactNode, wide: boolean): SetupNode {
  return {
    id: card.cardId,
    node,
    face: <SetupCardFace card={card} wide={wide} />,
    wide,
    paper: setupPaper(card.mood),
  };
}

function viewOf(setup: Setup, step: SetupStep): SetupCardView {
  const place = setup.cards.findIndex(({ id }) => id === step.id);
  return {
    step: step.id,
    cardId: setupCardId(step.id),
    words: step.words,
    covers: step.covers,
    // After the step that made the project, which is the first of the count.
    place: place < 0 ? null : place + 2,
    total: place < 0 ? null : setupCount(setup).total,
    mood: setup.hasRun ? "sunrise" : "night",
  };
}

async function GitHubLoaded({ scope, card }: { scope: ProjectScope; card: SetupCardView }) {
  const projectId = scope.project.id;
  const setup = await loadOrFallback<GitHubSetup>({
    operation: "onboarding_github",
    distinctId: `project:${projectId}`,
    fallback: {
      toLink: null,
      canInstall: false,
      account: null,
      repositoriesHref: `${projectSettingsRoot(projectId)}/repositories`,
    },
    load: async () => {
      const [repositories, canInstall] = await Promise.all([
        listProjectRepositories(projectId, repositoryLinkDeps()),
        gitHubAppReady(),
      ]);
      const [installation] = repositories.installations;
      return {
        toLink: repositoriesToLink({
          isAdmin: scope.role === "admin",
          appReady: canInstall,
          installations: repositories.installations.length,
          linked: repositories.linked,
          available: repositories.available,
        }),
        canInstall,
        account: installation
          ? { login: installation.account, kind: installation.accountType }
          : null,
        repositoriesHref: `${projectSettingsRoot(projectId)}/repositories`,
      };
    },
  });
  return <GitHubCard projectId={projectId} card={card} setup={setup} />;
}

/** Where the key goes, for a way that needs it, once this tab no longer has it. */
function KeyNote({ projectId, hasApiKey }: { projectId: string; hasApiKey: boolean }) {
  return (
    <p className="text-xs text-fg-subtle">
      The key goes in <code className="font-mono text-fg-muted">{QUICKSTART_KEY_ENV}</code>.{" "}
      <ApiKeyCta
        projectId={projectId}
        hasApiKey={hasApiKey}
        className="text-fg-muted underline decoration-line-strong underline-offset-4 hover:text-fg"
      />
    </p>
  );
}

/** The edition's importer of past runs, in the evidence of the traces card. */
async function Importer({
  scope: { project, organization },
  slot,
}: {
  scope: ProjectScope;
  slot: NonNullable<EditionUi["HealthImports"]>;
}) {
  const imports = await loadOrFallback({
    operation: "onboarding_backfill_imports",
    distinctId: `project:${project.id}`,
    fallback: null,
    load: () => slot.load(project.id),
  });
  if (!imports) {
    return (
      <p className="text-ui text-fg-muted">The imports cannot be read now. Try again later.</p>
    );
  }
  return (
    <slot.Importer
      projectId={project.id}
      windowOptions={windowOptionsForPlan(getAgentHealthLimits(organization).agentHealthWindowDays)}
      initialImports={imports.list}
      variant="sources"
      contactUrl={imports.contactUrl}
      readingBuilding={false}
    />
  );
}

async function WatchLoaded({
  scope,
  card,
  last,
}: {
  scope: ProjectScope;
  card: SetupCardView;
  last: boolean;
}) {
  const projectId = scope.project.id;
  const [signals, target] = await Promise.all([
    readWatchSignals(projectId),
    loadOrFallback<WatchTarget>({
      operation: "onboarding_alert_target",
      distinctId: `project:${projectId}`,
      fallback: { kind: "console" },
      load: () => watchTarget(scope),
    }),
  ]);
  const setup: WatchSetup = {
    signals,
    target,
  };
  return (
    <WatchCard
      projectId={projectId}
      card={card}
      projectName={scope.project.name}
      last={last}
      setup={setup}
    />
  );
}

async function watchTarget({ project, organization, role }: ProjectScope): Promise<WatchTarget> {
  const target = await alertTarget({ id: project.id, organizationId: organization.id });
  if (target) return { kind: "slack", label: target.label };
  const [app, connection] = await Promise.all([
    slackAppStatus(organization.id),
    getSlackConnection(organization.id),
  ]);
  const offer = slackOffer({
    isAdmin: role === "admin",
    connected: connection !== null && !connection.lost,
    canStore: secretBoxConfigured(),
    configured: app.kind === "edition" ? app.available : app.clientId !== null,
  });
  if (offer !== "connect") return { kind: offer ?? "console" };
  const query = new URLSearchParams({ projectId: project.id, returnTo: "onboarding" });
  return { kind: "connect", href: `/api/integrations/slack/start?${query}` };
}
