#!/usr/bin/env node
/**
 * A local server in Slack's place for `verify.sh --slack-chart`. It answers chat.postMessage,
 * conversations.info (a public channel the app is not in), conversations.join,
 * files.getUploadURLExternal, the upload URL and files.completeUploadExternal, logs each call as
 * one JSON line (the token is never written), and saves the uploaded bytes.
 *
 *   node fake-slack.mjs <port> <out-dir>
 *   -> <out-dir>/slack-calls.jsonl, <out-dir>/slack-chart.png
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const [port, out] = [Number(process.argv[2]), process.argv[3]];
const log = join(out, "slack-calls.jsonl");
const FILE_ID = "F0VERIFY01";
writeFileSync(log, "");

createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks);
    const path = request.url ?? "";
    const auth = request.headers.authorization ? "Bearer xoxb-…" : "none";
    if (path.startsWith("/upload/")) {
      writeFileSync(join(out, "slack-chart.png"), body);
      record({ call: "upload", path, auth, contentType: request.headers["content-type"], bytes: body.length });
      response.writeHead(200).end("OK");
      return;
    }
    const params = Object.fromEntries(new URLSearchParams(body.toString("utf8")));
    const method = path.replace(/^\/api\//, "");
    record({ call: method, auth, params });
    const answers = {
      // A public channel the app is not in: it joins it to share the file.
      "conversations.info": {
        ok: true,
        channel: { id: params.channel, is_private: false, is_member: false },
      },
      "conversations.join": { ok: true, channel: { id: params.channel } },
      "chat.postMessage": { ok: true, channel: params.channel, ts: "1797800000.000100" },
      "files.getUploadURLExternal": {
        ok: true,
        upload_url: `http://127.0.0.1:${port}/upload/v1/${FILE_ID}`,
        file_id: FILE_ID,
      },
      "files.completeUploadExternal": { ok: true, files: [{ id: FILE_ID }] },
    };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(answers[method] ?? { ok: true }));
  });
}).listen(port, "127.0.0.1");

function record(entry) {
  appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}
