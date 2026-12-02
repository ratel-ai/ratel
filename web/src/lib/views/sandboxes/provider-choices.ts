import type { Config } from "@/config";

/**
 * The ways an operator can run the VMs of sandboxes, as equal choices: the notice "Sandboxes are
 * not configured" and the Ratel Cloud section of the organization settings list them. Each is a
 * setting of the server (`provider-from-env.ts` picks one).
 */
export type SandboxProviderChoice = {
  /** The setting that picks it. */
  setting: string;
  title: string;
  text: string;
};

export const SANDBOX_PROVIDER_CHOICES: readonly SandboxProviderChoice[] = [
  {
    setting: "RATEL_CLOUD_API_KEY",
    title: "Ratel Cloud",
    text: "Runs the VMs on Ratel Cloud, under the quotas of your Ratel Cloud organization.",
  },
  {
    setting: "BOAT_API_KEY",
    title: "Boat",
    text: "Runs the VMs on your own Boat account.",
  },
  {
    setting: "SANDBOX_PROVIDER=local-docker",
    title: "Local Docker",
    text: "Runs each VM on the local Docker daemon. For development only: it has no isolation and does not run in production.",
  },
];

/**
 * The choices to show to the members of an organization. None in the Cloud composition: its
 * members do not run the server, and its VM vendor is not public.
 */
export function sandboxProviderChoices(
  composition: Config["app"]["composition"],
): readonly SandboxProviderChoice[] {
  return composition === "cloud" ? [] : SANDBOX_PROVIDER_CHOICES;
}
