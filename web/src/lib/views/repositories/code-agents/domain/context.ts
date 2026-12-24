import type { Candidate, TreeFile } from "./candidates";
import {
  holdsSecret,
  isIgnored,
  isInside,
  isLockFile,
  isSecretPath,
  isSource,
  sharedFolders,
} from "./paths";

/**
 * The files the model reads for one candidate: at most {@link CONTEXT_LIMITS}. The entry point,
 * the manifest, the Dockerfile and `ratel.yaml` come first, then the files the entry point imports
 * (where its model, prompts and tools usually are), then the project's other sources and text
 * files nearest the entry point first. A file that can hold a secret is never in the list.
 */

export type ContextFile = { path: string; content: string };

export const CONTEXT_LIMITS = { files: 40, bytes: 200 * 1024 } as const;

/** Text files beside the sources that often hold prompts or tool definitions. */
const TEXT_FILE = /\.(md|txt|ya?ml|json|toml|j2|jinja2?|prompt|mustache|hbs)$/i;

/**
 * The paths to read for a candidate, in the order they are worth reading. `imports` are the
 * repository files the entry point imports, nearest first (`imports.ts`).
 */
export function contextPaths(
  candidate: Candidate,
  files: readonly TreeFile[],
  imports: readonly string[] = [],
): string[] {
  const first = [
    candidate.entryPoint,
    candidate.manifestPath,
    candidate.dockerfilePath,
    candidate.configPath,
  ].filter((path): path is string => path !== null);
  const rest = files
    .filter(
      (file) =>
        isInside(file.path, candidate.folder) &&
        !isIgnored(file.path) &&
        !isLockFile(file.path) &&
        (file.size ?? 0) <= CONTEXT_LIMITS.bytes &&
        (isSource(file.path, candidate.language) || TEXT_FILE.test(file.path)),
    )
    .map((file) => file.path)
    .sort(
      (a, b) =>
        sharedFolders(b, candidate.entryPoint) - sharedFolders(a, candidate.entryPoint) ||
        a.split("/").length - b.split("/").length ||
        a.localeCompare(b),
    );
  return [...new Set([...first, ...imports, ...rest])]
    .filter((path) => !isSecretPath(path))
    .slice(0, CONTEXT_LIMITS.files);
}

/**
 * The files as they go to the model: no secret file, at most {@link CONTEXT_LIMITS} in count and
 * in UTF-8 bytes. A file that would pass the byte budget is left out, and the next ones still
 * have their chance.
 */
export function packContext(files: readonly ContextFile[]): ContextFile[] {
  const packed: ContextFile[] = [];
  let bytes = 0;
  for (const file of files) {
    if (packed.length >= CONTEXT_LIMITS.files) break;
    if (isSecretPath(file.path) || holdsSecret(file.content)) continue;
    const size = Buffer.byteLength(file.content, "utf8");
    if (bytes + size > CONTEXT_LIMITS.bytes) continue;
    packed.push(file);
    bytes += size;
  }
  return packed;
}
