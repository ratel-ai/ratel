/**
 * The words of the page that waits for a run. Apart from `page-state-copy`, which reads the plans:
 * the blocks that draw these words run in the browser, where the Cloud edition's plans cannot load.
 */

export interface StateCopy {
  title: string;
  body: string;
}

/**
 * Model calls arrive and no run can be made of them: what is missing and what to send. `runSpans`:
 * a run span makes a run on its own (`HealthPageModel.runSpans`), so tool spans are one of two ways.
 */
export function toolSpansCopy(runSpans = false): StateCopy {
  return runSpans
    ? {
        title: "Model calls arrive, but no runs",
        body: "A run on this page starts from a run span (invoke_agent or invoke_workflow) or from a tool call. Send one run span around each run and the first reading follows. Runs that call tools also need one span per tool call.",
      }
    : {
        title: "Model calls arrive, but no tool calls",
        body: "Every run on this page is built from the tools your agent calls. Send one span per tool call and the first reading follows.",
      };
}
