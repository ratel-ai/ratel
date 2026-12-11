# `lib/adapters` (L0)

`oss/`: the open-source implementation of every port in `lib/contracts`. One file per port, no
I/O beyond logging and environment reads. The Cloud implementations live in the private checkout
at `ee/src`, never here.

`oss/entitlements.ts` has no plans and no caps, except the trace properties of its own a project may
index: the setting `MAX_INDEXED_PROPERTIES_PER_PROJECT` (20 by default), under an organization's
`limit_overrides`. Its `limitNotice` names the one of the two to raise.

`oss/embedding-provider.ts` reads its own variables (ADR-0018); a refused call carries its `status` for the model status: `EMBEDDING_BASE_URL` (any server
that speaks `/embeddings`; alone, a server that asks for no key), `EMBEDDING_API_KEY` and
`EMBEDDING_MODEL`. Without the first two it follows `OPENAI_API_KEY` as before. The OpenAI key,
`OPENAI_BASE_URL` and `OPENAI_EMBEDDING_MODEL` are never used with `EMBEDDING_BASE_URL`, so
decisions and embeddings can sit on different servers. An `EMBEDDING_BASE_URL` that is not an
http or https address, or no setting at all, is the local hashing vectorizer, and nothing calls out.
The exception: `oss/remote-sandbox-builder.ts` and `oss/remote-simulator-model.ts`, the
`SandboxBuilderPort` and `SimulatorModelPort` of an open-source install on Ratel Cloud (ADR-0015).
They call Ratel Cloud only through the client that the core gives them (`contracts/cloud-remote/client.ts`
is its shape). `views/repositories/ratel-cloud/` sets them for a project only with the key, the
project's setting on and the service on in Ratel Cloud. Their tests run the core contract tests
against the fake Ratel Cloud server (`views/sandboxes/tests/fake-ratel-cloud-server.ts`).
