import { expect, test } from "bun:test";
import { isLargeAttachmentUploadRequest, limitRequestBody } from "../src/attachment-limits.ts";

const path = "/agent-attachment-drafts/test-draft/attachments";

test("the attachment allowance requires an exact upload path, method and valid draft id", () => {
  expect(isLargeAttachmentUploadRequest("POST", path)).toBe(true);
  expect(isLargeAttachmentUploadRequest("PUT", path)).toBe(false);
  for (const other of [path + "/", path + "/delete", path + "/../attachments", path.replace("test-draft", "%2e%2e"), path.replace("test-draft", "tiny")]) {
    expect(isLargeAttachmentUploadRequest("POST", other)).toBe(false);
  }
});

test("declared overflow leaves the body unread; accepted headers still require bounded bytes", async () => {
  const req = (length: number) => new Request("http://localhost/files", { method: "POST", headers: { "content-length": String(length) }, body: "abc" });
  const declared = req(3);
  const rejected = await limitRequestBody(declared, false, 2);
  expect(rejected instanceof Response && rejected.status).toBe(413);
  expect(declared.bodyUsed).toBe(false);
  const streamed = await limitRequestBody(req(1), false, 2);
  expect(streamed instanceof Response && streamed.status).toBe(413);
});
