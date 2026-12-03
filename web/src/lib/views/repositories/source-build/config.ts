import { posix } from "node:path";
import { parse } from "yaml";
import { type RatelYaml, ratelYamlSchema } from "@/lib/views/sandboxes/domain/config";

/** What the configuration of a source build reads about its code agent. */
export type SourceAgent = {
  name: string;
  /** The project folder of the agent; `""` is the repository's root. */
  folder: string;
  /** The Dockerfile that detection found, from the repository's root. */
  dockerfilePath: string | null;
  /** The `ratel.yaml` that detection found, from the repository's root. */
  configPath: string | null;
};

export type SourceBuildConfig = { ok: true; config: RatelYaml } | { ok: false; reason: string };

/**
 * The `ratel.yaml` of a source build, with `image.dockerfile` and `image.context` as paths from the
 * root of the repository, which is where the build VM unpacks it. The rules are those of
 * `ratel push`: both paths are relative to the folder of `ratel.yaml`, and they default to
 * `Dockerfile` and `.`. With no `ratel.yaml` (`ratel push` refuses that case), the folder is the
 * agent's folder, the name is the agent's name, the input example is `{}`, and the Dockerfile is
 * the one detection found. Pure: `text` is the file, or null.
 */
export function sourceBuildConfig(agent: SourceAgent, text: string | null): SourceBuildConfig {
  if (text === null) {
    const dockerfile = agent.dockerfilePath ?? posix.join(agent.folder, "Dockerfile");
    return withImage(
      // `input` is required: the smoke check sends its example. The person changes it in ratel.yaml.
      { name: sandboxNameOf(agent.name), input: { example: {} } },
      agent.folder,
      posix.relative(agent.folder || ".", dockerfile),
      ".",
    );
  }
  let raw: unknown;
  try {
    raw = parse(text);
  } catch {
    return { ok: false, reason: `${agent.configPath}: the file is not valid YAML.` };
  }
  const parsed = ratelYamlSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.map(String).join(".") ?? "";
    return {
      ok: false,
      reason: `${agent.configPath}: ${where ? `${where}: ` : ""}${issue?.message}`,
    };
  }
  const config = parsed.data;
  const image = config.image;
  if (image && "ref" in image) {
    return {
      ok: false,
      reason: `${agent.configPath}: image.ref names an image, so there is nothing to build.`,
    };
  }
  const folder = posix.dirname(agent.configPath ?? posix.join(agent.folder, "ratel.yaml"));
  return withImage(config, folder, image?.dockerfile ?? "Dockerfile", image?.context ?? ".");
}

/** The name `ratel.yaml` allows (`^[a-z0-9][a-z0-9-]{0,62}$`), made from the agent's name. */
export function sandboxNameOf(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/, "");
  return slug || "agent";
}

function withImage(
  config: RatelYaml,
  folder: string,
  dockerfile: string,
  context: string,
): SourceBuildConfig {
  const fromRoot = (path: string) =>
    posix.normalize(posix.join(folder === "." ? "" : folder, path));
  const paths = { dockerfile: fromRoot(dockerfile), context: fromRoot(context) };
  if (Object.values(paths).some((path) => path.startsWith("..") || path.startsWith("/"))) {
    return { ok: false, reason: "The Dockerfile and its context must be inside the repository." };
  }
  // A path is an argument of `docker build`: a segment that starts with `-` could read as an option.
  if (Object.values(paths).some((path) => path.split("/").some((part) => part.startsWith("-")))) {
    return { ok: false, reason: "A path of the Dockerfile or its context must not start with -." };
  }
  return { ok: true, config: { ...config, image: paths } };
}
