# `lib/adapters` (L0)

`oss/`: the open-source implementation of every port in `lib/contracts`. One file per port, no
I/O beyond logging and environment reads. The Cloud implementations live in the private checkout
at `ee/src`, never here.

`oss/session.ts` and `oss/accounts/` are the open-source login (ADR-0027): named accounts of the
one organization, their sessions, the one-time setup token and the invite links (`accounts/members.ts`:
invites, roles and removal, the last admin always kept), in the `local_*` tables
(`accounts/schema.ts`), with their own small pool (`accounts/db.ts`: the platform's client is a
higher layer). `accounts/oidc.ts` is the sign-in with an OpenID Connect provider (PKCE, state,
nonce, the ID token checked with Node's `crypto`, the allowed domains and emails).
`accounts/demo.ts` is the demo launch link: a one-time token that `scripts/demo-link.sh` keeps,
used once at `/demo` for a session of the demo visitor. `accounts/demo-state.ts` is its rule, which
`store.ts` checks on each session of the visitor: `RATEL_DEMO_LAUNCH=1` and only demo projects.
`accounts/routes.ts` names the routes that need no session. `oss/proxy.ts` guards
every other request; `scripts/link-ee.mjs` copies `oss/proxy-entry.ts` to `web/src/proxy.ts` when
`ee/src` is absent, so the Cloud edition never runs it.
`oss/entitlements.ts` has no plans and no caps, except the trace properties of its own a project may
index: the setting `MAX_INDEXED_PROPERTIES_PER_PROJECT` (20 by default), under an organization's
`limit_overrides`. Its `limitNotice` names the one of the two to raise.

`oss/embedding-provider.ts` reads its own variables (ADR-0018); a refused call carries its `status` for the model status: `EMBEDDING_BASE_URL` (any server
that speaks `/embeddings`; alone, a server that asks for no key), `EMBEDDING_API_KEY` and
`EMBEDDING_MODEL`. Without the first two it follows `OPENAI_API_KEY` as before. The OpenAI key,
`OPENAI_BASE_URL` and `OPENAI_EMBEDDING_MODEL` are never used with `EMBEDDING_BASE_URL`, so
decisions and embeddings can sit on different servers. `config.ts` refuses an `EMBEDDING_BASE_URL`
that is not an http or https address, and one without `EMBEDDING_MODEL` unless it is
`api.openai.com`. No setting at all is the local hashing vectorizer, and nothing calls out.
The exception: `oss/remote-sandbox-builder.ts` and `oss/remote-simulator-model.ts`, the
`SandboxBuilderPort` and `SimulatorModelPort` of an open-source install on Ratel Cloud (ADR-0015).
They call Ratel Cloud only through the client that the core gives them (`contracts/cloud-remote/client.ts`
is its shape). `views/repositories/ratel-cloud/` sets them for a project only with the key, the
project's setting on and the service on in Ratel Cloud. Their tests run the core contract tests
against the fake Ratel Cloud server (`views/sandboxes/tests/fake-ratel-cloud-server.ts`).

`oss/provider-routing.ts` is the provider routing (ADR-0031): every organization gets the decision
vendor and the Claude backend that the configuration names. Its test holds it to the resolution
from before the port, for each setting.
