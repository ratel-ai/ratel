import { getRuntime } from "@/lib/composition/runtime";
import { requestRead } from "@/lib/contracts/request-read";

export async function GET() {
  // Answered per request, as before Cache Components: a liveness check must reach the server.
  await requestRead();
  const runtime = await getRuntime();
  return Response.json({ status: "ok", edition: runtime.edition });
}
