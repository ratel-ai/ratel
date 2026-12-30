import { consoleUrl } from "@/lib/mcp/public-origin";
import { mcpServerHref } from "@/lib/views/evals/paths";
import { sandboxesHref, sandboxHref } from "@/lib/views/sandboxes";
import { contentPersonStep } from "./content-access";

/**
 * The dead ends of the sandbox and evals loop that only a person can lift, as a tool result says
 * them: a sentence the agent relays (`personStep`) and the console page where it is done
 * (`consoleUrl`). A secret is named, never valued: an agent never asks for one or passes one on.
 */

/** An absolute console link for a path, or null when this deployment has no public origin. */
export type ConsoleLink = (path: string) => string | null;

export const defaultConsoleLink: ConsoleLink = consoleUrl;

/** No version is ready: an agent cannot push an image. */
export const PUSH_STEP =
  "A developer runs `ratel push` in the agent's folder and waits for the version to be ready.";

/** Secrets that neither the sandbox nor the project has. Names only. */
export function secretsStep(names: readonly string[], sandboxName: string): string {
  const which = names.length > 0 ? names.join(", ") : "the secrets the run names";
  return `A person sets ${which} in the Secrets section of the sandbox ${sandboxName} in the console. Never ask for a secret value or pass one to a tool.`;
}

export type PersonStep = { personStep: string; consoleUrl: string | null };

/** The step of a refusal reason, or null for a reason an agent can fix itself. */
export function personStepOf(
  refusal: {
    reason: string;
    sandbox?: string | undefined;
    secrets?: readonly string[] | undefined;
    /** On `not_ready`: the status of the version the call named or the eval pins. */
    versionStatus?: string | undefined;
    /** On `not_ready`: only versions of pull requests or other branches are ready. */
    onlyById?: boolean | undefined;
    /** The run of an MCP server: it brings its own step, or null for none. */
    server?: { id: string; personStep: string | null } | undefined;
  },
  projectId: string,
  link: ConsoleLink,
): PersonStep | null {
  if (refusal.server) {
    const { id, personStep } = refusal.server;
    return personStep === null
      ? null
      : { personStep, consoleUrl: link(mcpServerHref(projectId, id)) };
  }
  switch (refusal.reason) {
    case "missing_secrets":
      return {
        personStep: secretsStep(refusal.secrets ?? [], refusal.sandbox ?? "of the run"),
        consoleUrl: link(
          refusal.sandbox
            ? sandboxHref(projectId, refusal.sandbox, "secrets")
            : sandboxesHref(projectId),
        ),
      };
    case "not_ready":
    case "no_ready_version":
      // A named or pinned version, or a newest one still building: a push makes another version,
      // so the agent waits or picks another one, as the refusal says.
      if (refusal.versionStatus) return null;
      // A plain push of any branch would run by name. The refusal says which push helps.
      if (refusal.onlyById) return null;
      // The newest version failed with unset secrets: they come first, then a push.
      if (refusal.sandbox && refusal.secrets?.length) {
        return {
          personStep: `${secretsStep(refusal.secrets, refusal.sandbox)} Then a developer runs \`ratel push\` again.`,
          consoleUrl: link(sandboxHref(projectId, refusal.sandbox, "secrets")),
        };
      }
      return { personStep: PUSH_STEP, consoleUrl: link(sandboxesHref(projectId)) };
    case "no_content_access":
      return contentPersonStep(projectId, link);
    default:
      return null;
  }
}

/** The step as fields of a result part: `consoleUrl` left out when there is no link. */
export function stepFields(step: PersonStep | null) {
  if (!step) return {};
  return {
    personStep: step.personStep,
    ...(step.consoleUrl ? { consoleUrl: step.consoleUrl } : {}),
  };
}
