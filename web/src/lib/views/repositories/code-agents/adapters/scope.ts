import { sql } from "drizzle-orm";
import { codeAgents } from "../schema";

/**
 * The folder whose files are an agent's own code: its project folder for an agent found by its
 * folder, and the folder of its entry point for an agent found by its agent key. Ten pipelines
 * of one app share the app's folder; a change under `web/src/lib/readings/topics/` is the topics
 * pipeline's, not all ten's. A pull request's agents and a push's agents read it.
 */
export const agentScopeFolder = sql<string>`case
  when ${codeAgents.agentKey} = '' or position('/' in ${codeAgents.entryPoint}) = 0 then ${codeAgents.folder}
  else regexp_replace(${codeAgents.entryPoint}, '/[^/]*$', '')
end`;
