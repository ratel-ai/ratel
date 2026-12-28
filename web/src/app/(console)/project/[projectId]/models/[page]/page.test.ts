import assert from "node:assert/strict";
import { test } from "node:test";
import { isValidElement, type ReactElement, Suspense } from "react";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { composition } from "@/lib/composition";
import type { EditionUi } from "@/lib/contracts/composition";
import CompactionPage from "../compaction/page";
import {
  EditionPageActions,
  EditionPageDescription,
  EditionPageTitle,
  EditionProjectContent,
  EditionProjectSkeleton as EditionProjectPageLoading,
} from "./edition-page";
import EditionProjectPage, { generateMetadata } from "./page";

const EditionProjectRoute = EditionProjectContent;

const params = (page: string) => Promise.resolve({ projectId: "p1", page });
const is404 = (err: { digest?: string }) => String(err.digest).includes("404");

function Embeddings() {
  return null;
}

function ApiSkeleton() {
  return null;
}

function DocsLink() {
  return null;
}

const Nothing = () => null;

async function withUi(ui: Partial<EditionUi>, run: () => Promise<void>) {
  const saved = composition.ui;
  composition.ui = async () => ({ RootProvider: Nothing, AccountMenuItems: Nothing, ...ui });
  try {
    await run();
  } finally {
    composition.ui = saved;
  }
}

test("a project page is a 404 without the edition's slot", async () => {
  await assert.rejects(EditionProjectRoute({ params: params("embeddings") }), is404);
});

test("the edition's page renders at its key, with its title; any other key is a 404", async () => {
  await withUi(
    { ProjectPages: { embeddings: { title: "Embeddings", Page: Embeddings } } },
    async () => {
      const element = await EditionProjectRoute({ params: params("embeddings") });
      assert.ok(isValidElement(element));
      assert.equal(element.type, Embeddings);
      assert.deepEqual(element.props, { projectId: "p1" });
      assert.deepEqual(await generateMetadata({ params: params("embeddings") }), {
        title: "Embeddings",
      });
      await assert.rejects(EditionProjectRoute({ params: params("tool-picker") }), is404);
      await assert.rejects(EditionProjectRoute({ params: params("constructor") }), is404);
    },
  );
});

test("compaction keeps its own route: a redirect to the context split", async () => {
  await assert.rejects(
    CompactionPage({ params: Promise.resolve({ projectId: "p1" }) }),
    (err: { digest?: string }) => String(err.digest).includes("/project/p1?peek=context"),
  );
});

test("the edition page's title, sentence and actions fill the header; none for an unknown key", async () => {
  await withUi(
    {
      ProjectPages: {
        embeddings: {
          title: "Embeddings",
          description: "Turn text into vectors.",
          Actions: DocsLink,
          Page: Embeddings,
        },
        bare: { title: "Bare", Page: Embeddings },
      },
    },
    async () => {
      assert.equal(await EditionPageTitle({ params: params("embeddings") }), "Embeddings");
      assert.equal(
        await EditionPageDescription({ params: params("embeddings") }),
        "Turn text into vectors.",
      );
      const actions = await EditionPageActions({ params: params("embeddings") });
      assert.ok(isValidElement(actions));
      assert.equal(actions.type, DocsLink);
      assert.deepEqual(actions.props, { projectId: "p1" });
      assert.equal(await EditionPageDescription({ params: params("bare") }), null);
      assert.equal(await EditionPageActions({ params: params("bare") }), null);
      assert.equal(await EditionPageTitle({ params: params("constructor") }), null);
    },
  );
});

test("the route draws its header before it reads the key, then the edition's skeleton", () => {
  const never = new Promise<never>(() => {});
  const tree = EditionProjectPage({ params: never }) as ReactElement<{
    children: ReactElement<{ fallback?: ReactElement }>[];
  }>;
  const [header, body] = tree.props.children;
  assert.equal(header?.type, ConsoleHeader);
  assert.equal(body?.type, Suspense);
  assert.equal(body?.props.fallback?.type, EditionProjectPageLoading);
});

test("while an edition page loads, the route shows the edition's skeleton, not the project Overview's", async () => {
  assert.equal(await EditionProjectPageLoading(), null, "nothing without an edition skeleton");
  await withUi({ ProjectPageSkeleton: ApiSkeleton }, async () => {
    const element = await EditionProjectPageLoading();
    assert.ok(isValidElement(element));
    assert.equal(element.type, ApiSkeleton);
  });
});
