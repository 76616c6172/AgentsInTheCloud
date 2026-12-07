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
  const consume = async (request: Request) => new Response(await request.text());
  expect((await limitRequestBody(declared, false, consume, 2)).status).toBe(413);
  expect(declared.bodyUsed).toBe(false);
  expect((await limitRequestBody(req(1), false, consume, 2)).status).toBe(413);
  expect((await limitRequestBody(req(1), false, async () => new Response(), 2)).status).toBe(413);
});

test("streamed overflow cancels the source and aborts the handler before it sees the excess chunk", async () => {
  let cancelled = false;
  let aborted = false;
  const source = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(Uint8Array.of(1, 2)); },
    cancel() { cancelled = true; },
  });
  const request = new Request("http://localhost/files", { method: "POST", body: source });
  const received: number[] = [];
  const response = await limitRequestBody(request, false, async limited => {
    try {
      for await (const chunk of limited.body!) received.push(...chunk);
    } catch {
      aborted = limited.signal.aborted;
    }
    return new Response(null, { status: 502 });
  }, 3);
  expect(received).toEqual([1, 2]);
  expect(cancelled).toBe(true);
  expect(aborted).toBe(true);
  expect(response.status).toBe(413);
});
