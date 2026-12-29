import type { ComponentType, ReactNode } from "react";
import type { AgentCardsPort } from "@/lib/contracts/agent-cards";
import type { AnalysisFilterPort } from "@/lib/contracts/analysis-filter";
import type { ApiKeyCreationPort } from "@/lib/contracts/api-key-creation";
import type { ApiKeySecretsPort } from "@/lib/contracts/api-key-secrets";
import type { BundleStore } from "@/lib/contracts/bundle-store";
import type { ClosedQuestionsPort } from "@/lib/contracts/closed-questions";
import type { EmbeddingProviderPort } from "@/lib/contracts/embedding-provider";
import type { EntitlementsPort } from "@/lib/contracts/entitlements";
import type { EvalJudgePort } from "@/lib/contracts/eval-judge";
import type { CoreFlag, FeatureFlagsPort } from "@/lib/contracts/feature-flags";
import type {
  ImportedRunsPort,
  ImportSummary,
  ImportWindowOption,
} from "@/lib/contracts/imported-runs";
import type { McpOAuthPort } from "@/lib/contracts/mcp-oauth";
import type { OnboardingPort } from "@/lib/contracts/onboarding";
import type { OnboardingCardProps, OnboardingPlanPort } from "@/lib/contracts/onboarding-plan";
import type { ProviderRoutingPort } from "@/lib/contracts/provider-routing";
import type { RegistryPort } from "@/lib/contracts/registry";
import type { RemoteVmProvider } from "@/lib/contracts/remote-vms";
import type { SandboxBuilderPort } from "@/lib/contracts/sandbox-builder";
import type { Organization, SessionPort } from "@/lib/contracts/session";
import type { SimulatorModelPort } from "@/lib/contracts/simulator-model";
import type { SlackAppPort } from "@/lib/contracts/slack-app";
import type { TelemetryPort } from "@/lib/contracts/telemetry";
import type { ToolCorpusPort } from "@/lib/contracts/tool-corpus";
import type { TraceMeteringPort } from "@/lib/contracts/trace-metering";
import type { TraceReanalysisPort } from "@/lib/contracts/trace-reanalysis";
import type { UsageLimitsPort } from "@/lib/contracts/usage-limits";
import type { WorkspaceNamePort } from "@/lib/contracts/workspace-name";

/**
 * The port set a composition supplies (ADR-0004). It lives among the contracts because both
 * sides of the boundary annotate against it: the core assembles one in `lib/composition/ports.ts`,
 * and the private modules in `ee/` declare one through the `#ee-composition` seam. The seam
 * resolves to a single candidate so the open-source build excludes the private modules, which
 * means this shared type is what keeps the two shapes from drifting.
 */
/** A project as the shell lists it, from the core: one of any organization the reader belongs to. */
export type EditionProject = {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  isDemo: boolean;
};

/** What the Agent health page hands an edition's importer. */
export type HealthImporterProps = {
  projectId: string;
  windowOptions: readonly ImportWindowOption[];
  initialImports: readonly ImportSummary[];
  /**
   * `history`: the list of imports and the dialog, under a state block that offers the import.
   * `dialog`: only the dialog, opened from the page menu (`openHealthImport`).
   * `sources`: the sources to pick from, then the list of imports: the onboarding's import step.
   * An edition built before it may draw `history` instead.
   */
  variant: "history" | "dialog" | "sources";
  contactUrl: string | null;
  /** A reading is being built right now from imported runs. */
  readingBuilding: boolean;
};

/** A project's live public share link, as the member's dialog shows it. */
export type HealthShareLink = {
  token: string;
  windowDays: number;
  createdAt: string;
  viewCount: number;
  lastViewedAt: string | null;
};

/** What the Agent health page hands an edition's share dialog. */
export type HealthShareProps = {
  projectId: string;
  /** The window the page shows now; a new link opens on it. */
  windowDays: number;
  /** The live link, or null when sharing is off. */
  initialLink: HealthShareLink | null;
  /** Whether this reader may turn the link on or off. */
  canManage: boolean;
};

/** What a live public token opens: the link, its project and the project's organization. */
export type SharedHealthLink = {
  linkId: string;
  /** The window chosen when the link was made. */
  windowDays: number;
  project: { id: string; name: string };
  /** The edition may pass its wider row: the entitlements port reads the plan from it. */
  organization: Organization;
};

/**
 * An entry an edition adds to the command palette. Running it dispatches `event` on `window`; the
 * edition's overlay (`EditionUi.ConsoleOverlays`) listens for it. Plain data, so it crosses from
 * the server to the client.
 */
export type EditionCommandAction = {
  id: string;
  label: string;
  keywords?: readonly string[];
  event: string;
};

/**
 * How a shared link to the app previews (OpenGraph, Twitter card): the canonical origin and the
 * words a chat or social card shows.
 */
export type LinkPreview = {
  /** The public origin, e.g. `https://app.example.com`: the base for metadata URLs. */
  origin: string;
  siteName: string;
  title: string;
  description: string;
  /**
   * The social card a shared link shows: an absolute URL, or a path on `origin` such as `/og.png`.
   * Without it the card has no picture.
   */
  image?: string;
};

/**
 * What an edition adds to the console's UI. Loaded by the layouts, never at boot. Each optional
 * component replaces what the open-source console shows in its place, which is the default.
 */
/** Where the person is in the onboarding flow, for a backdrop that follows it. */
export type OnboardingBackdropProps = {
  /** From 0 to 1: the share of the flow's steps done or skipped. */
  level?: number;
  /** The step on screen; it changes when the person moves to another one. */
  step?: string;
};

export type EditionUi = {
  /**
   * Wraps the whole app inside the root layout's request boundary: it renders per request, after
   * `connection()`, so it may read the environment and the request (a publishable key, a cookie).
   */
  RootProvider: ComponentType<{ children: ReactNode }>;
  /**
   * The upsell beside the agent's limit state in the Agent tab (ADR-0016), shown when a cap
   * warns or refused. `cap` says which: upgrade this organization, or any one of the person's.
   * Absent, the tab shows the state only.
   */
  AgentLimitUpsell?: ComponentType<{
    cap: "organization" | "user";
    refused: boolean;
    organizationId: string;
  }>;
  /**
   * The link preview, read per request by the root layout's metadata, after `connection()`.
   * Absent, it names this deployment (`APP_NAME`, `BASE_URL`).
   */
  linkPreview?: () => LinkPreview;
  /** Menu items above the docs in the account menu. */
  AccountMenuItems: ComponentType;
  /**
   * Menu items after the keyboard shortcuts, at the foot of the account menu: the edition's tools
   * and its sign-out. Nothing follows the shortcuts without it.
   */
  AccountMenuEndItems?: ComponentType;
  /**
   * The top of the rail, in place of the project switcher: organizations and projects. Given the
   * projects of every organization the reader belongs to.
   */
  ScopeSwitcher?: ComponentType<{ projects: readonly EditionProject[]; collapsed: boolean }>;
  /**
   * The first-run screen's art (`/onboarding`): the full-bleed backdrop. Without it, the core's
   * soft light.
   */
  OnboardingArt?: {
    /** Follows the flow: it may fill with `level` and react when `step` changes. */
    Backdrop: ComponentType<OnboardingBackdropProps>;
    /** No longer drawn by the core (the naming step from before the flow had it). */
    Emblem?: ComponentType<{ tone?: "coral" | "mint" }>;
  };
  /**
   * The components of the edition's onboarding steps, by step id (`onboardingPlan`). The core draws
   * the card, its art and its words; each part is optional. `Evidence` is the right half (a
   * `SplitCardEvidence` of the design system): without it the card is as wide as its message.
   * `Actions` is the row of buttons, in place of the primary link and "Not now" (`skip`); a help
   * card always has "Back to setup" in its corner. `Provider` wraps
   * the card, for state that both halves share. They act through `useOnboardingCard`
   * (`onboarding-card.ts`).
   */
  OnboardingCards?: Readonly<
    Record<
      string,
      {
        Provider?: ComponentType<OnboardingCardProps & { children: ReactNode }>;
        Evidence?: ComponentType<OnboardingCardProps>;
        Actions?: ComponentType<OnboardingCardProps>;
      }
    >
  >;
  /**
   * Fields that the edition adds to the welcome card, under the project's name: named inputs of
   * the core's form. `onboardingPlan` checks and keeps what they hold.
   */
  OnboardingWelcomeFields?: ComponentType<{
    organization: { id: string; slug: string; name: string };
    /** The first project of the organization: its sample project does not count. */
    firstProject: boolean;
  }>;
  /**
   * A short line under the signed-in person's name and email at the top of the account menu (Cloud:
   * "Local session (auth bypassed)" under its local sign-in bypass), or null for none.
   */
  accountNote?: () => Promise<string | null>;
  /**
   * The body of `/organizations`, which otherwise redirects to the console's entry. The console
   * page draws the header ("Organizations") and the body's skeleton; this draws only the body.
   */
  OrganizationsPage?: ComponentType;
  /** The actions of the `/organizations` header (Cloud: create an organization). None otherwise. */
  OrganizationsPageActions?: ComponentType;
  /**
   * The body of `/org/<slug>/team`, a 404 otherwise. The console page draws the header
   * ("Members") and the body's skeleton; this draws only the body.
   */
  MembersPage?: ComponentType<{ slug: string }>;
  /** The actions of the Members header (Cloud: invite, for an admin). None otherwise. */
  MembersPageActions?: ComponentType<{ slug: string }>;
  /**
   * The body of `/org/<slug>/billing`, a 404 otherwise. The console page draws the header
   * ("Billing") and the body's skeleton; this draws only the body.
   */
  OrganizationBillingPage?: ComponentType<{
    slug: string;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
  }>;
  /** The sentence under the Billing title (the organization's plan). None otherwise. */
  OrganizationBillingDescription?: ComponentType<{
    slug: string;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
  }>;
  /**
   * Edition organization-nav paths to hide for one organization (`composition.organizationNav`
   * entries by `path`), by slug. Nothing is hidden when absent.
   */
  hiddenOrganizationNav?: (slug: string) => Promise<readonly string[]>;
  /**
   * Project pages at `/project/<id>/models/<key>`, by key; any other key is a 404. The console page
   * draws the header from `title`, `description` and `Actions`; `Page` draws only the body.
   */
  ProjectPages?: Readonly<
    Record<
      string,
      {
        title: string;
        /** The sentence under the title. */
        description?: string;
        /** The header's actions. */
        Actions?: ComponentType<{ projectId: string }>;
        Page: ComponentType<{ projectId: string }>;
      }
    >
  >;
  /**
   * The body's skeleton while an edition project page loads, under the header the console page
   * draws. Nothing without it.
   */
  ProjectPageSkeleton?: ComponentType;
  /** Project settings > General, under the core's own sections (Cloud: analysis sampling). */
  ProjectGeneralSettings?: ComponentType<{ projectId: string }>;
  /** A section at the foot of the Evals page: who judges, and the project's own key. Absent otherwise. */
  EvalJudgeSettings?: ComponentType<{ projectId: string }>;
  /** Organization settings > General, read-only otherwise. */
  OrganizationGeneralSettings?: ComponentType<{ slug: string }>;
  /** Organization settings > Danger zone, absent otherwise. */
  OrganizationDangerSettings?: ComponentType<{ slug: string }>;
  /**
   * A bar above the whole console, absent otherwise (Cloud's admin support session). It may set
   * `--support-bar` on `:root` to its height; the shell's sticky parts sit below it.
   */
  ConsoleBanner?: ComponentType;
  /**
   * Wraps each console page inside the shell, absent otherwise. Cloud catches a write refused in
   * an admin support session here, so the page and the banner stay on screen.
   */
  ConsoleBoundary?: ComponentType<{ children: ReactNode }>;
  /**
   * Mounted once in the console shell, after the page and its dialogs, absent otherwise (Cloud's
   * feedback dialog and diagnostics menu). It opens on the window events its command actions and
   * account menu items dispatch.
   */
  ConsoleOverlays?: ComponentType;
  /** Entries the edition adds to the command palette, before the console's own; none otherwise. */
  commandActions?: readonly EditionCommandAction[];
  /** `/`, in place of the console's entry redirect. */
  RootPage?: ComponentType;
  /**
   * Wraps the console shell and the first-run screen, absent otherwise. It renders before the
   * shell resolves its data, so it may show something else instead (Cloud's waitlist).
   */
  ConsoleAccessGate?: ComponentType<{ children: ReactNode }>;
  /**
   * Agent health's importer (past runs read from another product), absent otherwise: the page
   * then offers no import and reads `imports: []`.
   */
  HealthImports?: {
    /** The project's recent imports, and where a customer whose import is held can book time. */
    load(projectId: string): Promise<{ list: readonly ImportSummary[]; contactUrl: string | null }>;
    /** How the page's copy names each import source, by source id. */
    sourceLabel: Readonly<Record<string, string>>;
    Importer: ComponentType<HealthImporterProps>;
  };
  /**
   * Public share links for Agent health, absent otherwise: the page then offers no sharing and
   * `/share/health/<token>` answers 404. The link, its token and who may manage it are the
   * edition's; the public pages and the redacted report they show are the core's.
   */
  HealthShare?: {
    /**
     * The project's live link, and whether the signed-in reader may manage it. Null when sharing
     * must not be offered to this reader (Cloud: inside an admin support session).
     */
    load(projectId: string): Promise<{ link: HealthShareLink | null; canManage: boolean } | null>;
    /** Mounted once on the page; it opens when the page menu asks (`openHealthShare`). */
    Dialog: ComponentType<HealthShareProps>;
    /** The live link behind a token; null for malformed, unknown and revoked tokens alike. */
    resolve(token: string): Promise<SharedHealthLink | null>;
    /** Counts one view of the public page. */
    recordView(linkId: string): Promise<void>;
  };
};

/** What the core lends an edition: capabilities over core data that only the core implements. */
export type CoreServices = {
  toolCorpus: ToolCorpusPort;
  importedRuns: ImportedRunsPort;
  /**
   * Project creation for a page the edition owns. Optional so an edition built against an older
   * core still type-checks; the core always lends it.
   */
  onboarding?: OnboardingPort;
  /**
   * The value the deployment's configuration forces for a core switch, or undefined. An edition's
   * own flag reads (a diagnostics view) apply it first, as `featureEnabled` does. Optional so an
   * edition built against an older core still type-checks; the core always lends it.
   */
  forcedFlag?: (flag: CoreFlag) => boolean | undefined;
  /**
   * Removes what the core keeps of an organization outside its projects: its Slack workspace, whose
   * token Slack is asked to end, and its Slack app. Call it before the organization is deleted; it
   * may run again. Optional so an edition built against an older core still type-checks; the core
   * always lends it.
   */
  forgetOrganization?: (organizationId: string) => Promise<void>;
  /**
   * The VM service for the remote VMs of the edition (ADR-0015), with its own deployment id; null
   * when no VM service is set up. Optional so an edition built against an older core still
   * type-checks.
   */
  remoteVms?: () => RemoteVmProvider | null;
  /**
   * The analysis of stored traces that ingest did not analyze (`trace-reanalysis.ts`). Optional so
   * an edition built against an older core still type-checks; the core always lends it.
   */
  traceReanalysis?: TraceReanalysisPort;
  /**
   * The cards of a project's agent, for an edition's own pages (`agent-cards.ts`): post a card as
   * the Project Agent's own, list the project's shared cards, and close an open one. Optional so
   * an edition built against an older core still type-checks; the core always lends it.
   */
  agentCards?: AgentCardsPort;
};

export type CompositionPorts = {
  session: SessionPort;
  entitlements: EntitlementsPort;
  telemetry: TelemetryPort;
  /**
   * Deprecated: no core code calls it since "Test a search" was removed. Optional so an edition
   * that still supplies it type-checks; the core ignores it. Remove once no edition supplies it.
   */
  embeddingProvider?: EmbeddingProviderPort;
  registry: RegistryPort;
  /**
   * Absent in the open-source edition. The core calls it once at startup, before the first
   * request, with what only the core implements.
   */
  connect?: (core: CoreServices) => void;
  /** Absent in the open-source edition. A loader, so the boot path never imports the UI. */
  ui?: () => Promise<EditionUi>;
  /**
   * Whether an import of past runs is storing runs for the project right now; an Agent health
   * reading made meanwhile is marked early. Absent in the open-source edition, which has no
   * importer, so no import is ever running.
   */
  importRunning?: (projectId: string) => Promise<boolean>;
  /**
   * The import of past runs storing runs for the project right now, with how many it has stored
   * so far (the newest, when several run); null when none is. Agent health's freshness line says
   * "Importing history" from it, and the core prefers it to `importRunning`. Absent in the
   * open-source edition, which has no importer.
   */
  runningImport?: (projectId: string) => Promise<{ runsImported: number } | null>;
  /**
   * Where the import of the project's past runs stands, for the onboarding flow's backfill step
   * (`lib/console/onboarding/flow`): done, running, or todo (nothing imported yet); null hides the
   * step for this project. Absent in the open-source edition, which has no importer, so the step
   * is hidden.
   */
  backfillState?: (projectId: string) => Promise<"done" | "running" | "todo" | null>;
  /**
   * Absent in the open-source edition, where the MCP endpoint takes project API keys only. With
   * it, an MCP client may sign in through a browser and send the identity provider's token.
   */
  mcpOAuth?: McpOAuthPort;
  /**
   * Absent in the open-source edition, whose organization is named by `RATEL_ORG_NAME`. With it,
   * the person who made a workspace names it with its first project, on the naming step.
   */
  workspaceName?: WorkspaceNamePort;
  /**
   * How the edition changes the onboarding (ADR-0040): the order of its steps, steps of its own,
   * and what happens with its fields on the welcome card. Absent in the open-source edition, which
   * uses the plan of the core.
   */
  onboardingPlan?: OnboardingPlanPort;
  /**
   * Absent in the open-source edition, where a key is stored as hash and prefix only and shown
   * once. With it, the core hands every key it issues to the edition, which keeps it (sealed) for
   * a later reveal on its own pages, and the core's copy says the key can be revealed later.
   */
  apiKeySecrets?: ApiKeySecretsPort;
  /**
   * Absent in the open-source edition, where a new API key is never refused. With it, the edition
   * may refuse an organization new keys until a date; existing keys keep working.
   */
  apiKeyCreation?: ApiKeyCreationPort;
  /**
   * How the edition names the product in copy. `full` opens the MCP server's instructions and,
   * as a slug, names the server and its 401 realm ("Ratel", `ratel`); `short` is the
   * service doing the work in a sentence ("Ratel builds one once searches arrive", "Ratel
   * override"). Absent in the open-source edition, whose copy keeps its neutral words ("Ratel",
   * `APP_NAME`).
   */
  productName?: { full: string; short: string };
  /**
   * Absent in the open-source edition, where each core switch is its configured value
   * (`flags.<key>` in `web/src/config.ts`, or `experimentalFeatures`) for the whole deployment.
   * With it, the edition decides each switch per organization, project and person; a value the
   * configuration forces still comes first. Read through `featureEnabled` (`lib/platform/experimental-features.ts`).
   */
  featureFlags?: FeatureFlagsPort;
  /**
   * An edition's own question engine. Absent in the open-source edition, where the outcome reading
   * behind Sentiment analysis (`readings/trace-signals/outcomes`) puts its closed questions to the
   * core's engine: the deployment's decision vendor (`readings/decisions/closed-questions.ts`,
   * feature `outcome_questions`). With it, and while it is configured, the edition's engine is
   * asked first. With neither, the reading asks nothing and writes its rule and lexicon rows. Both
   * run under the per-run cap and the answer cache.
   */
  closedQuestions?: ClosedQuestionsPort;
  /**
   * What happens to each trace live ingest receives. Absent, the composition uses the open-source
   * default: nothing is metered and every trace is analyzed.
   */
  traceMetering?: TraceMeteringPort;
  /**
   * Kafka topics the worker consumes besides the configured ones (`INGEST_KAFKA_TOPICS`), read
   * again every few seconds while it runs, so that a topic can come or go without a restart. A
   * list, never a pattern. Absent in the open-source edition.
   */
  ingestTopics?: () => Promise<readonly string[]>;
  /**
   * The Kafka topic an organization's telemetry goes to when this core writes to Kafka
   * (`INGEST_KAFKA_WRITE`, ADR-0010). `undefined`: the configured one (`INGEST_KAFKA_WRITE_TOPIC`).
   * A rejection refuses the request with 503. Absent in the open-source edition, where every
   * organization goes to the configured topic.
   */
  ingestTopicFor?: (organizationId: string) => Promise<string | undefined>;
  /**
   * What keeps analysis off a trace that was stored but not analyzed. Absent, the composition uses
   * the open-source default: no filter.
   */
  analysisFilter?: AnalysisFilterPort;
  /**
   * The limits of each project and the record of what it used. Absent, the core's own adapter
   * (`lib/adapters/oss/usage-limits.ts`) enforces the hard limits and keeps no usage records.
   * Read through `usageLimits` (`lib/platform/usage-limits.ts`).
   */
  usageLimits?: UsageLimitsPort;
  /**
   * Where pushed sandbox bundles are. Absent, the core keeps them in a folder of the machine
   * (`sandboxes.bundleDir`), which the web and the worker process must share.
   */
  sandboxBundles?: BundleStore;
  /**
   * The judge of evals. Absent, the core asks its configured decision engine
   * (`lib/views/evals/adapters/decision-judge.ts`).
   */
  evalJudge?: EvalJudgePort;
  /**
   * The builder of simulated sandboxes. Absent in the open-source edition, where simulated
   * sandboxes are off: the console offers only the image path, and a simulated build is refused
   * with `builder_unavailable`. The core keeps the build's state, limits, budget and Slack message.
   */
  sandboxBuilder?: SandboxBuilderPort;
  /**
   * The model of a simulated tool call with no recorded match. Absent in the open-source edition,
   * where only an exact recorded match answers and any other call is refused with
   * `no_simulator_model`. The core keeps the budget and the model-call line.
   */
  simulatorModel?: SimulatorModelPort;
  /**
   * Absent in the open-source edition, where an organization saves its own Slack app in its
   * settings. With it, the edition supplies the app and the settings show no app fields.
   */
  slackApp?: SlackAppPort;
  /**
   * Which decision vendor and which Claude backend serve each organization (ADR-0034). Absent, the
   * core's adapter (`lib/adapters/oss/provider-routing.ts`) gives every organization what the
   * configuration names. Read through `providersFor` (`lib/platform/provider-routing.ts`).
   */
  providerRouting?: ProviderRoutingPort;
};

export const PORT_NAMES = [
  "session",
  "entitlements",
  "telemetry",
  "registry",
] as const satisfies readonly (keyof CompositionPorts)[];
