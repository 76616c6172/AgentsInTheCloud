import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachmentDraftDir, attachmentDraftsDir, listStagedAttachments, moveAttachmentDraft, stageAttachment } from "../src/server/attachment-drafts.ts";
import { handleAttachmentRequest, uploadAttachment } from "../src/server/attachment-routes.ts";

const draft = "test-upload";
const url = new URL(`http://localhost/agent-attachment-drafts/${draft}/attachments?filename=my+file.bin&row=upload-row`);
const bytes = new Uint8Array([0, 255, 13, 10, 128, 0]);
let directory: string;
const previous = process.env.ATELIER_DATA_DIR;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "attachment-upload-"));
  process.env.ATELIER_DATA_DIR = directory;
});
afterEach(async () => {
  if (previous === undefined) delete process.env.ATELIER_DATA_DIR;
  else process.env.ATELIER_DATA_DIR = previous;
  await rm(directory, { recursive: true });
});

for (const multipart of [false, true]) {
  test(`stages exact binary bytes and returns the attachment chip (multipart=${multipart})`, async () => {
    const form = new FormData();
    form.append("file", new File([bytes], "my file.bin"));
    const route = new URL(url);
    if (multipart) route.searchParams.delete("filename");
    const response = await handleAttachmentRequest(new Request(route, { method: "POST", body: multipart ? form : bytes }), route);
    expect(response?.status).toBe(200);
    const chip = await response!.text();
    expect(chip).toContain('target="upload-row"');
    expect(chip).toContain("my file.bin");
    const [attachment] = await listStagedAttachments(draft);
    expect(attachment!.size).toBe(bytes.length);
    expect(await Bun.file(attachment!.path).bytes()).toEqual(bytes);
  });
}

test("rejects an oversized declared length without staging a file", async () => {
  const request = new Request(url, { method: "POST", body: bytes, headers: { "Content-Length": "10737418241" } });
  const response = await handleAttachmentRequest(request, url);
  expect(response?.status).toBe(413);
  expect(await response!.text()).toContain("10 GiB");
  expect(request.bodyUsed).toBe(false);
  expect(await readdir(directory)).toEqual([]);
});

for (const multipart of [false, true]) {
  test(`rejects streamed overflow and removes partial data (multipart=${multipart})`, async () => {
    const form = new FormData();
    form.append("file", new File([bytes], "overflow.bin"));
    const body = multipart ? form : new ReadableStream({ start(controller) {
      controller.enqueue(bytes.subarray(0, 4));
      controller.enqueue(bytes.subarray(4));
      controller.close();
    } });
    const route = new URL(url);
    if (multipart) route.searchParams.delete("filename");
    const request = new Request(route, { method: "POST", body });
    request.headers.set("content-length", "1");
    const response = await uploadAttachment(draft, request, route, 5);
    expect(response.status).toBe(413);
    expect(await readdir(attachmentDraftsDir())).toEqual([draft]);
    expect(await readdir(attachmentDraftDir(draft))).toEqual([]);
  });
}

test("moving a draft doesn't move a partial upload into the new draft", async () => {
  await stageAttachment(draft, new File([bytes], "ready.bin"));
  const opened = Promise.withResolvers<void>();
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const uploading = stageAttachment(draft, { name: "partial.bin", stream() { opened.resolve(); return stream.readable; } });
  await opened.promise;
  const target = "new-draft";
  await moveAttachmentDraft(draft, target);
  await stream.writable.abort(new Error("disconnected"));
  await expect(uploading).rejects.toThrow("disconnected");
  expect(await readdir(attachmentDraftsDir())).toEqual([target]);
  const [ready] = await listStagedAttachments(target);
  expect(await readdir(attachmentDraftDir(target))).toEqual([ready!.id]);
});

test("a broken upload leaves no partial attachment directory", async () => {
  let first = true;
  const body = new ReadableStream<Uint8Array>({ pull(controller) {
    if (first) controller.enqueue(bytes);
    else controller.error(new Error("upload disconnected"));
    first = false;
  } });
  const response = handleAttachmentRequest(new Request(url, { method: "POST", body }), url);
  await expect(response).rejects.toThrow("upload disconnected");
  expect(await readdir(attachmentDraftsDir())).toEqual([draft]);
  expect(await readdir(attachmentDraftDir(draft))).toEqual([]);
});
