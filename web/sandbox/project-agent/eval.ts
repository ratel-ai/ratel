import { recordUsage } from "@ratel-ai/sdk/serve";
import { serve } from "@ratel-ai/vercel-ai-sdk";
import { checkHarness } from "./harness";
import { answering, claudeModel, NO_MODEL, readParams } from "./models";
import { type RunCaseDeps, runCase } from "./run-case";
import { scriptedModel } from "./scripted-model";

/**
 * The entry of the image: serves the cases on Ratel's run contract. `start.sh` starts it after the
 * two databases.
 *
 * EVAL_MODEL chooses a model with no network, on this machine only: `scripted` does each case as its
 * script says, and `silent` answers with an empty text. `ratel.yaml` does not declare it, so no run
 * on Ratel can use it.
 */

const PORT = Number(process.env.PORT ?? 8080);
// `start.sh` sets "none" when there is no key (`ratel doctor`): the job of the app stops before it makes its
// tools without a key, and doctor must see the tools.
const apiKey = process.env.ANTHROPIC_API_KEY === "none" ? undefined : process.env.ANTHROPIC_API_KEY;

if (process.argv[2] === "check-harness") {
  process.exit((await checkHarness(PORT)) ? 0 : 1);
}
await serve(
  ({ input, params }) => {
    const chosen = readParams(params);
    return runCase(input, { params: chosen, modelOf: modelFor(chosen), recordUsage });
  },
  { port: PORT },
);
console.log(`The project agent's eval listens on port ${PORT}.`);

function modelFor(params: RunCaseDeps["params"]): RunCaseDeps["modelOf"] {
  if (process.env.EVAL_MODEL === "scripted")
    return (theCase, data) => scriptedModel(theCase.script(data));
  if (process.env.EVAL_MODEL === "silent") return () => answering("");
  const model = apiKey ? claudeModel(apiKey, params) : NO_MODEL;
  return () => model;
}
