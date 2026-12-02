import type {
  SandboxBuilderPort,
  SandboxBuildRequest,
  SandboxBuildResult,
  SandboxBuildStatus,
  SandboxToolNote,
} from "./sandbox-builder";

export type FakeSandboxBuilderOptions = {
  /** Called with the lent push key: a test pushes its version with it. Default: nothing. */
  onPush?: (pushKey: string) => Promise<void>;
  /** Whether it asks for the push key at all. Default true. */
  pushes?: boolean;
  status?: SandboxBuildStatus;
  spendUsd?: number;
  /** Default: `code` for each tool of the request. */
  toolNotes?: SandboxToolNote[];
  /** Thrown after the push, as a fault of the builder. */
  throws?: Error;
  /** Called first, before the build works: a test changes the world here. */
  onStart?: (request: SandboxBuildRequest) => Promise<void>;
};

export type FakeSandboxBuilder = SandboxBuilderPort & {
  /** Each request it got, in order. */
  readonly requests: SandboxBuildRequest[];
};

/**
 * The sandbox builder in memory, for tests and the demo: it reads the repository, starts one VM,
 * writes the repository into it, asks for the push key and hands it to `onPush`, deletes the VM and
 * ends as the options say. No model is called.
 */
export function createFakeSandboxBuilder(
  options: FakeSandboxBuilderOptions = {},
): FakeSandboxBuilder {
  const requests: SandboxBuildRequest[] = [];
  return {
    requests,
    async build(request, tools) {
      requests.push(request);
      await options.onStart?.(request);
      const end = (status: SandboxBuildStatus, log: string): SandboxBuildResult => ({
        status,
        log,
        spendUsd: options.spendUsd ?? 1.5,
        toolNotes:
          options.toolNotes ??
          request.toolNames.map((name) => ({ name, source: "code", notes: "Written in code." })),
      });
      const repository = await tools.readRepository();
      let vmRef: string;
      try {
        ({ vmRef } = await tools.vm.start({ egress: [], ttlS: request.limits.minutes * 60 }));
      } catch {
        return { ...end("failed", "fake builder: no VM started\n"), spendUsd: 0, toolNotes: [] };
      }
      try {
        await tools.vm.writeFile(vmRef, { path: "/home/user/repo.tgz", body: repository });
        await tools.vm.exec(vmRef, { command: "true", timeoutS: 60 });
        if (options.pushes !== false) await options.onPush?.(await tools.pushKey());
        if (options.throws) throw options.throws;
        return end(options.status ?? "succeeded", "fake builder: built\n");
      } finally {
        await tools.vm.delete(vmRef);
      }
    },
  };
}
