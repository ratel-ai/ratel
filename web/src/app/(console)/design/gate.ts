/**
 * Who may open the design-system gallery (`/design`): a development server, or a deployment with
 * `RATEL_EXPERIMENTAL_FEATURES=1`. A production build without the flag answers 404, and no nav
 * links to it.
 */
export function galleryEnabled({
  nodeEnv,
  experimentalFeatures,
}: {
  nodeEnv: string | undefined;
  experimentalFeatures: boolean;
}): boolean {
  return nodeEnv !== "production" || experimentalFeatures;
}
