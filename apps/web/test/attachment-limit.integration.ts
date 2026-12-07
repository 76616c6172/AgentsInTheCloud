import assert from "node:assert/strict";
import { request } from "node:http";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_REQUEST_BODY_BYTES } from "@agents-in-the-cloud/shared/attachment-limits";

const base = new URL(Bun.argv[2] ?? "http://localhost:3000");
const url = new URL(`/agent-attachment-drafts/${crypto.randomUUID()}/attachments?filename=limit.bin`, base);

function probe(length: number, origin: string) {
  return new Promise<{ status?: number; body: string }>((resolve, reject) => {
    const upload = request(url, { method: "POST", headers: { Origin: origin, "Content-Length": length }, signal: AbortSignal.timeout(5000) }, async response => {
      const chunks = await Array.fromAsync(response);
      resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() });
      upload.destroy();
    });
    upload.on("error", reject);
    upload.flushHeaders();
  });
}

assert.equal((await probe(MAX_ATTACHMENT_REQUEST_BODY_BYTES, "null")).status, 403);
assert.equal((await probe(MAX_ATTACHMENT_REQUEST_BODY_BYTES + 1, "null")).status, 413);
const over = await probe(MAX_ATTACHMENT_BYTES + 1, base.origin);
assert.equal(over.status, 413);
assert.match(over.body, /10 GiB/);
console.log(`${base.origin}: Content-Length ${MAX_ATTACHMENT_BYTES + 1} -> ${over.status} ${over.body} (sent 0 body bytes)`);
