import { recordUsage } from "@ratel-ai/sdk/serve";
import { serve } from "@ratel-ai/vercel-ai-sdk";
import { CASES, type EvalCase } from "./cases";
import { answering } from "./models";
import { type CaseOutput, type RunCaseDeps, runCase, TOOL_MODES } from "./run-case";
import { scriptedModel } from "./scripted-model";

/**
 * The check of the harness, with no network: a model that does each case as its script says must
 * pass every case, and a model that says nothing must pass only the cases where silence is correct.
 * Each output, sent again as a replay, must get the same result. The runs of each day must be the same
 * before the first case and after the last one: an incident goes away with its case. Each case goes through the HTTP contract of Ratel, with the tool modes of `ratel.yaml`.
 */

const PARAMS: RunCaseDeps["params"] = { model: "claude-sonnet-5-5", effort: "default" };

const MODELS: Record<
  string,
  { modelOf: RunCaseDeps["modelOf"]; passes(theCase: EvalCase): boolean }
> = {
  scripted: {
    modelOf: (theCase, data) => scriptedModel(theCase.script(data)),
    passes: () => true,
  },
  silent: {
    modelOf: () => answering(""),
    passes: ({ facts, writes }) => !facts && !writes,
  },
};

export async function checkHarness(port: number): Promise<boolean> {
  let wrong = 0;
  for (const [name, { modelOf, passes }] of Object.entries(MODELS)) {
    const server = await serve(
      ({ input }) => runCase(input, { params: PARAMS, modelOf, recordUsage }),
      {
        port,
      },
    );
    const before = await runsOfDays(port);
    for (const theCase of CASES) {
      const { output, error, calls } = await post(port, theCase);
      const expected = passes(theCase);
      // The same output as a replay gets the same result.
      const again = await post(port, theCase, output);
      const ok = output?.passed === expected && again.output?.passed === expected && !error;
      if (!ok) wrong += 1;
      const why =
        error ??
        (ok ? "" : ` ${JSON.stringify({ ...output, answer: output?.answer.slice(0, 300) })}`);
      console.log(
        `${ok ? "ok   " : "WRONG"} ${name.padEnd(8)} ${theCase.id.padEnd(38)} ${output?.passed ? "pass" : "fail"} ${calls.join(" ")}${why}`,
      );
    }
    const after = await runsOfDays(port);
    if (after !== before) {
      wrong += 1;
      console.log(`WRONG ${name.padEnd(8)} The cases changed the data: ${before} -> ${after}`);
    }
    await server.close();
  }
  console.log(
    wrong === 0 ? `The harness is correct on ${CASES.length} cases.` : `${wrong} wrong results.`,
  );
  return wrong === 0;
}

/** The reference facts about single days, of a case that changes nothing. */
async function runsOfDays(port: number): Promise<string> {
  const { output, error } = await post(port, CASES[0] as EvalCase);
  if (!output) throw new Error(`The first case gave no output:${error}`);
  return output.referenceFacts.filter((line) => line.startsWith("On ")).join(" ");
}

async function post(
  port: number,
  { id, message }: EvalCase,
  replay?: CaseOutput,
): Promise<{ output?: CaseOutput; error?: string; calls: string[] }> {
  const response = await fetch(`http://127.0.0.1:${port}/ratel/run`, {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close" },
    body: JSON.stringify({
      v: 1,
      runId: `check-${id}`,
      input: { case: id, message, ...(replay ? { replay } : {}) },
      params: {},
      tools: Object.fromEntries(Object.entries(TOOL_MODES).map(([name, mode]) => [name, { mode }])),
      fixtures: [],
    }),
  });
  const body = (await response.json()) as {
    output?: CaseOutput;
    error?: { message: string };
    toolCalls?: { name: string; mode: string }[];
  };
  return {
    output: body.output,
    ...(response.ok ? {} : { error: ` ${body.error?.message ?? response.status}` }),
    calls: (body.toolCalls ?? []).map(({ name, mode }) => `${name}:${mode}`),
  };
}
