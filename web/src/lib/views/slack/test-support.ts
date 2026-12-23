import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeRequest {
  path: string;
  authorization: string;
  params: Record<string, string>;
}

/** A file's bytes, posted to an upload URL (a path under `/upload/`). */
export interface FakeUpload {
  path: string;
  authorization: string;
  type: string;
  bytes: number[];
}

/** A local server in Slack's place: what it got, and what it answers next. */
export async function fakeSlack() {
  const fake = {
    url: "",
    received: [] as FakeRequest[],
    uploads: [] as FakeUpload[],
    /** The status of the next uploads. */
    uploadStatus: 200,
    answer: (_request: FakeRequest, _response: ServerResponse): void => {},
    /** The answer of every next call, as JSON: Slack answers 200 on failure too. */
    json(body: unknown) {
      fake.answer = (_, response) => {
        response.end(JSON.stringify(body));
      };
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      if (request.url?.startsWith("/upload/")) {
        fake.uploads.push({
          path: request.url,
          authorization: request.headers.authorization ?? "",
          type: request.headers["content-type"] ?? "",
          bytes: [...body],
        });
        response.writeHead(fake.uploadStatus).end("OK");
        return;
      }
      const got = {
        path: request.url ?? "",
        authorization: request.headers.authorization ?? "",
        params: Object.fromEntries(new URLSearchParams(body.toString("utf8"))),
      };
      fake.received.push(got);
      fake.answer(got, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}
