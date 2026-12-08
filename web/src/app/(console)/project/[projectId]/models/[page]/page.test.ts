import assert from "node:assert/strict";
import { test } from "node:test";
import { isValidElement } from "react";
import { composition } from "@/lib/composition";
import type { EditionUi } from "@/lib/contracts/composition";
import CompactionPage from "../compaction/page";
import EditionProjectPageLoading from "./loading";
import EditionProjectRoute, { generateMetadata } from "./page";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

const params = (page: string) => Promise.resolve({ projectId: "p1", page });
const is404 = (err: { digest?: string }) => String(err.digest).includes("404");

function Embeddings() {
  return null;
}

function ApiSkeleton() {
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

test("while an edition page loads, the route shows the edition's skeleton, not the project Overview's", async () => {
  assert.equal(await EditionProjectPageLoading(), null, "nothing without an edition skeleton");
  await withUi({ ProjectPageSkeleton: ApiSkeleton }, async () => {
    const element = await EditionProjectPageLoading();
    assert.ok(isValidElement(element));
    assert.equal(element.type, ApiSkeleton);
  });
});
