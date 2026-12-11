import { CONTACT_RULES } from "@/lib/ingest/pii/rules/contact";
import { FINANCIAL_RULES } from "@/lib/ingest/pii/rules/financial";
import { NAME_RULES } from "@/lib/ingest/pii/rules/names";
import { NATIONAL_ID_RULES } from "@/lib/ingest/pii/rules/national-ids";
import { DEVICE_RULES, NETWORK_RULES } from "@/lib/ingest/pii/rules/network";
import type { PiiRule } from "@/lib/ingest/pii/rules/rule";
import { VENDOR_KEY_RULES } from "@/lib/ingest/pii/rules/vendor-keys";

/** Every pattern rule. The order does not decide a result: overlaps are settled in `merge.ts`. */
export const PII_RULES: readonly PiiRule[] = [
  ...VENDOR_KEY_RULES,
  ...CONTACT_RULES,
  ...NAME_RULES,
  ...FINANCIAL_RULES,
  ...NATIONAL_ID_RULES,
  ...NETWORK_RULES,
  ...DEVICE_RULES,
];
