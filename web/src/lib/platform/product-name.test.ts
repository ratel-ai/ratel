import assert from "node:assert/strict";
import { test } from "node:test";
import { composition } from "@/lib/composition/ports";
import { setEditionServiceName } from "@/lib/platform/app-config";
import { sourceLabel } from "@/lib/synthesis/match-quality/view";
import { productName, productSlug } from "./product-name";

test("without an edition's name, the copy keeps its neutral words", () => {
  assert.equal(composition.productName, undefined);
  assert.equal(productName(), "Ratel");
  assert.equal(productSlug(), "ratel");
});

test("an edition's name: the full one and its slug", (t) => {
  composition.productName = { full: "Acme Edition", short: "Acme" };
  t.after(() => {
    composition.productName = undefined;
  });
  assert.equal(productName(), "Acme Edition");
  assert.equal(productSlug(), "acme-edition");
});

/**
 * Copy that names the service in a module whose own test is upstream's copy: an override is named
 * for the edition's service, as Cloud names it, and for `APP_NAME` without one.
 */
test("with an edition, a match-quality override is named for its service", (t) => {
  assert.equal(sourceLabel("override"), "Ratel override");
  setEditionServiceName("Cloud");
  t.after(() => setEditionServiceName(undefined));
  assert.equal(sourceLabel("override"), "Cloud override");
});
