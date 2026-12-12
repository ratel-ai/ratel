// Writes docs/settings.md from web/src/config.ts. `src/config-reference.test.ts` fails when they differ.
import { writeFileSync } from "node:fs";
import { renderSettingsReference } from "../src/config-reference";

writeFileSync(new URL("../../docs/settings.md", import.meta.url), renderSettingsReference());
