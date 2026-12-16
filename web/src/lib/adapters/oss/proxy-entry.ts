// The open-source edition's web/src/proxy.ts. `scripts/link-ee.mjs` copies this file there when
// ee/src is absent (the Cloud edition ships its own); the copy is gitignored. Next.js reads the
// matcher from the proxy file itself, so it is written out here, not imported.
export { proxy } from "@/lib/adapters/oss/proxy";

export const config = {
  // Next's build output never needs a session; every other path is decided in the proxy. A bundle
  // upload skips it too: Next holds up to 10 MB of a body that the proxy matches and cuts the rest,
  // and the route checks its own key (`views/sandboxes/push-api.ts`).
  matcher: ["/((?!_next/static|_next/image|api/v1/sandboxes/versions/[^/]+/bundle$).*)"],
};
