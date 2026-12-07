import assert from "node:assert/strict";
import { DEFAULT_MAX_REQUEST_BODY_BYTES, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_REQUEST_BODY_BYTES } from "@agents-in-the-cloud/shared/attachment-limits";
import { postUpload, uploadBytes } from "../../../packages/shared/test-support/http-upload.ts";

const base = new URL(Bun.argv[2] ?? "http://localhost:3000");
const draft = `/agent-attachment-drafts/${crypto.randomUUID()}`;
const upload = new URL(`${draft}/attachments?filename=limit.bin`, base);
const discard = new URL(`${draft}/discard`, base);
const headers = { origin: base.origin };
const large = DEFAULT_MAX_REQUEST_BODY_BYTES + 1;

assert.equal((await postUpload(discard, { ...headers, "content-length": large })).status, 413);
assert.equal((await postUpload(discard, { ...headers, "transfer-encoding": "chunked" }, uploadBytes(large))).status, 413);
const multipart = new URL(`${draft}/attachments`, base);
const multipartHeaders = { origin: "null", "content-type": "multipart/form-data; boundary=x" };
assert.equal((await postUpload(multipart, { ...multipartHeaders, "content-length": MAX_ATTACHMENT_REQUEST_BODY_BYTES })).status, 403);
assert.equal((await postUpload(multipart, { ...multipartHeaders, "content-length": MAX_ATTACHMENT_REQUEST_BODY_BYTES + 1 })).status, 413);
const over = await postUpload(upload, { ...headers, "content-length": MAX_ATTACHMENT_BYTES + 1 });
assert.equal(over.status, 413);
assert.match(over.body, /10 GiB/);
try {
  const accepted = await postUpload(upload, { ...headers, "content-length": large }, uploadBytes(large));
  assert.equal(accepted.status, 200);
  assert.match(accepted.body, /limit\.bin/);

  upload.searchParams.set("filename", "preview.svg");
  const svg = "<svg>" + " ".repeat(2048) + "</svg>";
  const staged = await fetch(upload, { method: "POST", headers, body: svg });
  assert.equal(staged.status, 200);
  const preview = /<img[^>]+src="([^"]+)"/.exec(await staged.text());
  assert.ok(preview);
  const response = await fetch(new URL(preview[1]!, base), { headers: { "accept-encoding": "gzip" }, decompress: false });
  assert.equal(response.headers.get("content-encoding"), null);
  assert.equal(await response.text(), svg);
} finally {
  assert.equal((await fetch(discard, { method: "POST", headers })).status, 204);
}
console.log(`${base.origin}: ordinary declared and chunked overflow -> 413; ${large}-byte attachment -> 200; raw and multipart ceilings enforced; SVG preview served without gzip`);
