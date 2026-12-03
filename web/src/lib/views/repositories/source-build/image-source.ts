/**
 * Where the image of an `image` agent comes from (decision build-on-ratel): `ratel_build`, Ratel
 * builds the Dockerfile of each commit (`Build on Ratel`); `ci`, the customer's CI runs
 * `ratel push --ci` (`Build in your CI`). Pure, for the tests.
 */
export const IMAGE_SOURCES = ["ratel_build", "ci"] as const;
export type ImageSource = (typeof IMAGE_SOURCES)[number];

/**
 * The source the Sandbox step selects first: the stored one, else `Build on Ratel` when Ratel
 * found a Dockerfile, else `Build in your CI`.
 */
export function proposedImageSource(agent: {
  imageSource: ImageSource | null;
  dockerfilePath: string | null;
}): ImageSource {
  if (agent.imageSource === "ratel_build" && !agent.dockerfilePath) return "ci";
  return agent.imageSource ?? (agent.dockerfilePath ? "ratel_build" : "ci");
}

/** Whether Ratel builds the agent's image: only a stored `ratel_build`, so older agents keep CI. */
export function buildsOnRatel(agent: {
  sandboxPath: string | null;
  imageSource: ImageSource | null;
}): boolean {
  return agent.sandboxPath === "image" && agent.imageSource === "ratel_build";
}
