/**
 * Sends the cases to a new dataset of Ratel: `pnpm sandbox:project-agent:load --dataset <name>`.
 * The rows hold the texts of this checkout, so load them from the commit that the image was built
 * from. The facts stay out: the image reads them from its database.
 */
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { CASES, groupOf } from "./cases";

const USAGE = `pnpm sandbox:project-agent:load --dataset <name> [--dry-run]

  --dry-run  Print the request. Send nothing.

It needs RATEL_API_KEY (a project key with the scopes evals:read and evals:write) and
RATEL_BASE_URL (the API root, with /api/v1). A dataset that has the name already is an error: give another name.`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { dataset: { type: "string" }, "dry-run": { type: "boolean", default: false } },
  });
  if (!values.dataset) {
    console.error(USAGE);
    return 2;
  }
  const body = datasetOf(values.dataset);
  if (values["dry-run"]) {
    console.log(JSON.stringify(body, null, 2));
    console.log(`Dry run: ${body.rows.length} cases, nothing sent.`);
    return 0;
  }
  const baseUrl = process.env.RATEL_BASE_URL?.trim().replace(/\/+$/, "");
  const apiKey = process.env.RATEL_API_KEY?.trim();
  if (!baseUrl || !apiKey) {
    console.error("Set RATEL_BASE_URL and RATEL_API_KEY first, or use --dry-run.");
    return 2;
  }
  const response = await fetch(`${baseUrl}/evals/datasets`, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    // A redirect would carry the key to another address.
    redirect: "error",
  });
  if (!response.ok) {
    console.error(`${response.status}: ${(await response.text()).slice(0, 500)}`);
    return 1;
  }
  console.log(`The dataset "${values.dataset}" has ${body.rows.length} cases.`);
  return 0;
}

/** One request: the API takes 100 rows. */
export function datasetOf(name: string) {
  return {
    name,
    description: "Synthetic cases of the project agent (web/sandbox/project-agent of ratel-ai/ratel).",
    rows: CASES.map((theCase) => ({
      kind: "values",
      name: theCase.id,
      values: { case: theCase.id, message: theCase.message },
      labels: [groupOf(theCase)],
    })),
  };
}
