import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { createElement, type ReactElement, type ReactNode, Suspense } from "react";
import ConsoleLayout from "@/app/(console)/layout";
import ProjectLayout from "@/app/(console)/project/[projectId]/layout";
import { FreshVisit } from "@/app/onboarding/FreshVisit";
import { onboardingScreen } from "@/app/onboarding/screen";
import { WelcomeCard } from "@/app/onboarding/WelcomeCard";
import HomePage from "@/app/page";
import { ConsoleFrame } from "@/components/console/shell/ConsoleFrame";
import { ConsoleShell } from "@/components/console/shell/ConsoleShell";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { ShellSkeleton } from "@/components/console/shell/ShellSkeleton";
import { assertComposition } from "@/instrumentation-node";
import { composition } from "@/lib/composition";
import { readBefore } from "@/lib/console/onboarding/plan/setup";
import type { CoreServices, EditionUi } from "@/lib/contracts/composition";

const editionUi = composition.ui;
const editionConnect = composition.connect;
const databaseUrl = process.env.DATABASE_URL;

beforeEach(() => {
  delete process.env.DATABASE_URL;
});

afterEach(() => {
  composition.ui = editionUi;
  composition.connect = editionConnect;
  if (databaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = databaseUrl;
});

const Nothing = () => null;

function useEdition(slots: Partial<EditionUi>): EditionUi {
  const ui: EditionUi = { RootProvider: Nothing, AccountMenuItems: Nothing, ...slots };
  composition.ui = async () => ui;
  return ui;
}

type Props = { children?: ReactNode };
const RootPage = () => null;
const Gate = ({ children }: Props) => children;
const Banner = () => null;

function layoutParts(tree: ReactElement<Props>) {
  const [banner, body] = tree.props.children as [ReactElement | null, ReactElement<Props>];
  return { banner, body };
}

test("the console layout draws the shell skeleton while the frame resolves (upstream's)", () => {
  const page = createElement("p");
  const tree = ConsoleLayout({ children: page }) as ReactElement<
    Props & { fallback: ReactElement }
  >;
  assert.equal(tree.type, Suspense);
  assert.equal(tree.props.fallback.type, ShellSkeleton);
  const frame = tree.props.children as ReactElement<Props>;
  assert.equal(frame.type, ConsoleFrame);
  assert.equal(frame.props.children, page);
});

test("OSS: the console renders the shell around the page, with no gate", async () => {
  composition.ui = undefined;
  const page = createElement("p");
  const { banner, body } = layoutParts(
    (await ConsoleFrame({ children: page })) as ReactElement<Props>,
  );
  assert.equal(banner, null);
  assert.equal(body.type, ConsoleShell);
  assert.equal(body.props.children, page);
});

test("an access gate wraps the shell before it renders, under the banner", async () => {
  const ui = useEdition({ ConsoleAccessGate: Gate, ConsoleBanner: Banner });
  const page = createElement("p");
  const { banner, body } = layoutParts(
    (await ConsoleFrame({ children: page })) as ReactElement<Props>,
  );
  assert.equal(banner?.type, Banner);
  assert.equal(body.type, Gate);
  const shell = body.props.children as ReactElement<{ ui: EditionUi; children: ReactNode }>;
  assert.equal(shell.type, ConsoleShell);
  assert.equal(shell.props.ui, ui);
  assert.equal(shell.props.children, page);
});

test("OSS: / keeps the console entry", async () => {
  composition.ui = undefined;
  const tree = (await HomePage()) as ReactElement<Props>;
  assert.equal(tree.type, ConsoleFrame, "the state sits in the console frame");
  assert.equal((tree.props.children as ReactElement).type, DatabaseUnavailable);
});

test("an edition without RootPage keeps the console entry", async () => {
  useEdition({ ConsoleAccessGate: Gate });
  const tree = (await HomePage()) as ReactElement<Props>;
  assert.equal(tree.type, ConsoleFrame, "the state sits in the console frame");
  assert.equal((tree.props.children as ReactElement).type, DatabaseUnavailable);
});

test("an edition's RootPage replaces /", async () => {
  useEdition({ RootPage });
  const tree = (await HomePage()) as ReactElement;
  assert.equal(tree.type, RootPage);
});

test("the access gate wraps the first-run screen too", async () => {
  const { step, ...progress } = await readBefore(
    {
      organization: { id: "o1", name: "Acme", slug: "acme" },
      member: null,
      restricted: false,
    },
    [],
    { report: assert.fail, githubReady: async () => false, githubDismissed: async () => false },
  );
  const form = {
    step,
    progress,
    organization: { id: "o1", name: "Acme", slug: "acme", isFirstProject: true },
    workspaceName: null,
  };
  composition.ui = undefined;
  const isPage = (page: ReactElement<Props>) => {
    assert.equal(page.type, FreshVisit);
    assert.equal((page.props.children as ReactElement).type, WelcomeCard);
  };
  isPage((await onboardingScreen(form)) as ReactElement<Props>);
  useEdition({ ConsoleAccessGate: Gate });
  const gated = (await onboardingScreen(form)) as ReactElement<Props>;
  assert.equal(gated.type, Gate);
  isPage(gated.props.children as ReactElement<Props>);
});

test("without a database the project layout returns its page, which says so itself", async () => {
  const page = createElement("p");
  const params = Promise.resolve({ projectId: "p1" });
  assert.equal(await ProjectLayout({ children: page, params }), page);
});

test("startup lends the edition the onboarding service", async () => {
  const lent: CoreServices[] = [];
  composition.connect = (core) => lent.push(core);
  await assertComposition();
  assert.equal(typeof lent[0]?.onboarding?.createFirstProject, "function");
});
