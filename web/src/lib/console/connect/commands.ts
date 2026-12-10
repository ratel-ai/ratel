/** The commands that use a connect code: the CLI where there is Node, `init.sh` where there is not. */
export function connectCommands(origin: string, code: string): { cli: string; sh: string } {
  const base = origin.replace(/\/+$/, "");
  return {
    cli: `npx @ratel-ai/cli connect ${code} --url ${base}`,
    sh: `curl -fsSL ${base}/init.sh | sh -s -- ${code}`,
  };
}
