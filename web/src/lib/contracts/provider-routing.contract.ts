import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  CLAUDE_BACKENDS,
  DECISION_VENDOR_NAMES,
  type OrganizationProviders,
  type ProviderRoutingPort,
} from "./provider-routing";

const KNOWN = "00000000-0000-4000-8000-0000000000a1";
const UNKNOWN = "00000000-0000-4000-8000-00000000ffff";

function wellFormed(providers: OrganizationProviders): void {
  assert.deepEqual(Object.keys(providers).sort(), ["claude", "decisions"]);
  assert.ok(
    providers.decisions === null ||
      (DECISION_VENDOR_NAMES as readonly string[]).includes(providers.decisions),
    `unknown decision vendor ${String(providers.decisions)}`,
  );
  assert.ok(
    providers.claude === null || (CLAUDE_BACKENDS as readonly string[]).includes(providers.claude),
    `unknown Claude backend ${String(providers.claude)}`,
  );
}

/**
 * What every adapter of the provider routing must do. Imported by the test of each adapter, which
 * gives one that knows the organization `KNOWN`.
 */
export function providerRoutingContract(
  label: string,
  make: () => ProviderRoutingPort | Promise<ProviderRoutingPort>,
): void {
  describe(`provider routing contract: ${label}`, () => {
    test("it names a known vendor and a known Claude backend, or none, for an organization", async () => {
      wellFormed(await (await make()).forOrganization(KNOWN));
    });

    test("it answers for an organization it does not know, without throwing", async () => {
      wellFormed(await (await make()).forOrganization(UNKNOWN));
    });

    test("it gives the same answer when asked again", async () => {
      const port = await make();
      assert.deepEqual(await port.forOrganization(KNOWN), await port.forOrganization(KNOWN));
    });

    test("a caller that changes an answer does not change the next one", async () => {
      const port = await make();
      const first = await port.forOrganization(KNOWN);
      const before = { ...first };
      first.decisions = null;
      first.claude = null;
      assert.deepEqual(await port.forOrganization(KNOWN), before);
    });
  });
}

export const PROVIDER_ROUTING_KNOWN_ORGANIZATION = KNOWN;
