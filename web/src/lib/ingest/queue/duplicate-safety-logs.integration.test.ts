import { envelopesOf, killedAtEveryStatement } from "./duplicate-safety-suite";
import { logsBody, modelCallBody } from "./test-support";

/** Logs and their spans in each order, killed on the way (`duplicate-safety-suite.ts`). */

killedAtEveryStatement("logs before their spans", async () => {
  const [traces, logs] = await envelopesOf({ traces: [modelCallBody()], logs: [logsBody()] });
  return [logs, traces];
});
killedAtEveryStatement("spans before their logs", () =>
  envelopesOf({ traces: [modelCallBody()], logs: [logsBody()] }),
);
killedAtEveryStatement("spans without a time", () =>
  envelopesOf({ traces: [modelCallBody("0")], logs: [logsBody()] }),
);
