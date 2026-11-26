import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultLinkPreview, siteMetadata } from "@/lib/platform/site-metadata";

test("the root metadata carries upstream's link preview: OpenGraph and a large Twitter card", () => {
  const metadata = siteMetadata("Acme", {
    siteName: "Acme Cloud",
    title: "Acme Cloud: the card's headline",
    description: "What the card says.",
  });
  assert.deepEqual(metadata.title, { default: "Acme", template: "%s · Acme" });
  assert.equal(metadata.description, "What the card says.");
  assert.deepEqual(metadata.icons, { icon: "/icon.png" });
  assert.deepEqual(metadata.openGraph, {
    title: "Acme Cloud: the card's headline",
    description: "What the card says.",
    siteName: "Acme Cloud",
    type: "website",
  });
  assert.deepEqual(metadata.twitter, {
    card: "summary_large_image",
    title: "Acme Cloud: the card's headline",
    description: "What the card says.",
  });
});

test("the root metadata names no host: the origin is runtime config, and a preview takes the shared URL", () => {
  const metadata = siteMetadata("Acme", { siteName: "Acme", title: "Acme", description: "d" });
  assert.equal(metadata.metadataBase, undefined);
  assert.equal((metadata.openGraph as { url?: string }).url, undefined);
});

test("a preview with an image puts it on the OpenGraph and the Twitter card", () => {
  const metadata = siteMetadata("Acme", {
    siteName: "Acme",
    title: "Acme",
    description: "d",
    image: "/og.png",
  });
  assert.deepEqual((metadata.openGraph as { images?: unknown }).images, ["/og.png"]);
  assert.deepEqual((metadata.twitter as { images?: unknown }).images, ["/og.png"]);
});

test("without an edition, the preview names this deployment and shows the social card", () => {
  assert.deepEqual(defaultLinkPreview("Ratel"), {
    siteName: "Ratel",
    title: "Ratel",
    description:
      "Ratel finds problems, fixes them and runs evals on your agent, for higher accuracy, lower latency and no wasted tokens, turn after turn.",
    image: "/og.png",
  });
});
