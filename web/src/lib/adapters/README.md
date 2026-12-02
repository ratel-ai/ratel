# `lib/adapters` (L0)

`oss/`: the open-source implementation of every port in `lib/contracts`. One file per port, no
I/O beyond logging and environment reads. The Cloud implementations live in the private checkout
at `ee/src`, never here.

The exception: `oss/remote-sandbox-builder.ts` and `oss/remote-simulator-model.ts`, the
`SandboxBuilderPort` and `SimulatorModelPort` of an open-source install on Ratel Cloud (ADR-0015).
They call Ratel Cloud only through the client that the core gives them (`contracts/cloud-remote/client.ts`
is its shape). `views/repositories/ratel-cloud/` sets them for a project only with the key, the
project's setting on and the service on in Ratel Cloud. Their tests run the core contract tests
against the fake Ratel Cloud server (`views/sandboxes/tests/fake-ratel-cloud-server.ts`).
