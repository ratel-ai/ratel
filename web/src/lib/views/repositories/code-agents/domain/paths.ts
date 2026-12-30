/** The path rules of the detection: what it never reads, what it never sends, what is a source. */

import type { Language } from "./frameworks";

/** Folders of dependencies, builds and caches: never the customer's agent code. */
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".venv",
  "venv",
  "env",
  "__pycache__",
  "site-packages",
  "dist",
  "build",
  "out",
  ".next",
  ".turbo",
  ".mastra",
  "vendor",
  "coverage",
  ".tox",
  ".mypy_cache",
  ".pytest_cache",
]);

/**
 * Files that can hold a secret. They are never read, never sent to the model and never uploaded
 * to Ratel Cloud: `.env` and its variants (`.envrc`, `.dev.vars`, `local.env.json`), private keys
 * and certificates, Terraform state, kubeconfig and the usual credential files.
 */
const SECRET_NAMES = [
  /^\.env(\..*)?$/i,
  /\.env$/i,
  /\.(pem|key|p12|pfx|jks|keystore|crt|cer|der|asc|gpg|kdbx)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^(credentials|secrets?)(\.[\w-]+)?$/i,
  /^service[-_]?account.*\.json$/i,
  /^\.(npmrc|pypirc|netrc|pgpass|htpasswd|envrc|git-credentials)$/i,
  /^\.dev\.vars(\..*)?$/i,
  /(^|\.)env(\.[\w-]+)*\.json$/i,
  /(^|\.)kubeconfig(\.(ya?ml|json))?$/i,
  /\.tfvars$/i,
  /\.tfstate(\.backup)?$/i,
];

/** Files whose name says nothing, but whose folder makes them credentials. */
const SECRET_PATHS = [/(^|\/)\.ssh\//, /(^|\/)\.kube\/config$/, /(^|\/)\.docker\/config\.json$/];

export function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The folder of a path: `""` for a file at the root. */
export function dirname(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** Whether `path` is inside `folder` (`""` is the root and holds everything). */
export function isInside(path: string, folder: string): boolean {
  return folder === "" || path.startsWith(`${folder}/`);
}

/** How many leading folders two paths share: `a/b/x.ts` and `a/b/c/y.ts` share 2. */
export function sharedFolders(a: string, b: string): number {
  const left = a.split("/").slice(0, -1);
  const right = b.split("/").slice(0, -1);
  let shared = 0;
  while (shared < left.length && shared < right.length && left[shared] === right[shared]) shared++;
  return shared;
}

/** Whether a path is under a folder of dependencies or build output. */
export function isIgnored(path: string): boolean {
  return path.split("/").some((part) => IGNORED_DIRS.has(part));
}

/** Whether a file can hold a secret: such a file is never read nor sent. */
export function isSecretPath(path: string): boolean {
  const name = basename(path);
  if (SECRET_NAMES.some((pattern) => pattern.test(name))) return true;
  if (SECRET_PATHS.some((pattern) => pattern.test(path))) return true;
  return CONFIG_FILE.test(name) && SECRET_WORD.test(name);
}

/** A file that a secret would be written in when not a source: JSON, YAML, TOML, INI, text. */
const CONFIG_FILE = /\.(json|ya?ml|toml|ini|cfg|conf|txt|properties)$/i;
/** A word that names a secret in a config file's name: `gcp-credentials.json`, `token.json`. */
const SECRET_WORD =
  /(credential|secret|token|adminsdk|private[-_]?key|api[-_]?key|password|passwd)/i;

/** Text that holds a private key, whatever the file is called. */
const SECRET_CONTENT = /-----BEGIN [A-Z ]*PRIVATE KEY-----|"private_key"\s*:/;

/** Whether a file's text holds a private key: such a file is never sent. */
export function holdsSecret(content: string): boolean {
  return SECRET_CONTENT.test(content);
}

/** The manifests that say a folder is a Python or a TypeScript project. */
export const MANIFESTS: Readonly<Record<string, Language>> = {
  "pyproject.toml": "python",
  "requirements.txt": "python",
  "package.json": "typescript",
};

const SOURCE_EXTENSIONS: Readonly<Record<Language, RegExp>> = {
  python: /\.py$/,
  typescript: /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/,
};

const TEST_FILE = /(^test_.*\.py$|_test\.py$|\.(test|spec)\.[cm]?[jt]sx?$|\.d\.ts$)/;
const TEST_DIR = /(^|\/)(tests?|__tests__|e2e|fixtures|examples?)\//;

/** Whether a path is a source file of the language that can define an agent (not a test). */
export function isSource(path: string, language: Language): boolean {
  if (!SOURCE_EXTENSIONS[language].test(path)) return false;
  return !TEST_FILE.test(basename(path)) && !TEST_DIR.test(path);
}

/**
 * Test data, mocks, seeds and stories: they copy the strings of the real code, so the search of
 * the agent keys never reads them (`fixtures.ts`, `user.fixture.ts`, `__mocks__/`, `seed/`).
 */
const FIXTURE_DIR =
  /(^|\/)(__fixtures__|__mocks__|fixtures?|mocks?|seeds?|stories|storybook|testdata|testing|test-support|test-utils)\//;
const FIXTURE_FILE =
  /(^|[._-])(fixtures?|mocks?|seeds?|stories|setup|test-support|test-utils|fake)(\.[\w-]+)?\.[cm]?[jt]sx?$|^(conftest|fixtures?|mocks?|seeds?|fake)\.py$/;

/** Whether a path is test data, a mock, a seed or a story: no agent key is searched in it. */
export function isFixturePath(path: string): boolean {
  return FIXTURE_DIR.test(path) || FIXTURE_FILE.test(basename(path));
}

/** Lock files: long, and they say nothing the manifest does not. */
export function isLockFile(path: string): boolean {
  return /^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|poetry\.lock|uv\.lock|Pipfile\.lock)$/.test(
    basename(path),
  );
}

/** `Dockerfile`, `Dockerfile.web` or `web.Dockerfile`, and not a source file with the name, such as `dockerfile.ts`. */
export function isDockerfile(path: string): boolean {
  if (/\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|md|json|ya?ml)$/i.test(path)) return false;
  return /^(Dockerfile|Containerfile)(\.[\w-]+)?$|\.Dockerfile$/i.test(basename(path));
}

export function isRatelConfig(path: string): boolean {
  return /^ratel\.ya?ml$/.test(basename(path));
}
