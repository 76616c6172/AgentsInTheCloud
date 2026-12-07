import { make as multipartParser, type Parser } from "multipasta";
import { canInlineAttachmentImage, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_REQUEST_BODY_BYTES } from "@agents-in-the-cloud/shared/attachment-limits";
import { extensionOf, imageMimeByExtension } from "@agents-in-the-cloud/shared/file-metadata";
import {
  AttachmentTooLarge,
  findStagedAttachment,
  removeAttachmentDraft,
  removeStagedAttachment,
  stageAttachment,
  validDraftId,
} from "./attachment-drafts.ts";
import { domId, turboStream, turboStreamResponse } from "@agents-in-the-cloud/shared";
import { matchRoute } from "@agents-in-the-cloud/shared/http";
import { renderAttachmentChip } from "./render-attachments.ts";

export const handleAttachmentRequest = async (request: Request, url: URL): Promise<Response | undefined> => {
  let params: string[] | undefined;
  if ((params = matchRoute(url, /^\/agent-attachment-drafts\/([^/]+)\/attachments\/([^/]+)$/)) && request.method === "GET") {
    const attachment = await findStagedAttachment(params[0], params[1]);
    if (!attachment || !canInlineAttachmentImage(attachment)) return new Response("Image not found", { status: 404 });
    return new Response(Bun.file(attachment.path), { headers: {
      "Content-Type": imageMimeByExtension[extensionOf(attachment.name)]!,
      "Cache-Control": "no-store, no-transform",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    } });
  }
  if ((params = matchRoute(url, /^\/agent-attachment-drafts\/([^/]+)\/attachments$/)) && request.method === "POST") {
    return await uploadAttachment(params[0], request, url);
  }
  if ((params = matchRoute(url, /^\/agent-attachment-drafts\/([^/]+)\/attachments\/([^/]+)\/delete$/)) && request.method === "POST") {
    return await deleteAttachment(params[0], params[1]);
  }
  if ((params = matchRoute(url, /^\/agent-attachment-drafts\/([^/]+)\/discard$/)) && request.method === "POST") {
    if (!validDraftId(params[0])) return new Response("invalid attachment draft", { status: 400 });
    await removeAttachmentDraft(params[0]);
    return new Response(null, { status: 204 });
  }
  return undefined;
};

export async function uploadAttachment(draftId: string, request: Request, url: URL, maxBytes = MAX_ATTACHMENT_BYTES): Promise<Response> {
  if (!validDraftId(draftId)) return turboStreamResponse("", { status: 400 });
  const name = url.searchParams.get("filename");
  const multipart = name === null && /^multipart\/form-data\b/i.test(request.headers.get("content-type") ?? "");
  try {
    const length = Number(request.headers.get("content-length"));
    if (length > (multipart ? MAX_ATTACHMENT_REQUEST_BODY_BYTES : maxBytes)) throw new AttachmentTooLarge();
    if (!multipart && name === null) return new Response("Missing filename", { status: 400 });
    const file = multipart ? multipartFile(request) : { name: name!, stream: () => request.body ?? new Blob().stream() };
    const staged = await stageAttachment(draftId, file, maxBytes);
    const target = url.searchParams.get("row") || domId("agent_draft_attach", draftId);
    return turboStreamResponse(turboStream("append", target, renderAttachmentChip(staged, draftId)));
  } catch (error) {
    if (error instanceof AttachmentTooLarge) return new Response(error.message, { status: 413 });
    if (error instanceof InvalidMultipart) return new Response(error.message, { status: 400 });
    throw error;
  }
}

class InvalidMultipart extends Error {}

function multipartFile(request: Request) {
  const body = request.body;
  if (!body) throw new InvalidMultipart("Missing file");
  let filename: string | undefined;
  let parser: Parser;
  const parts = new TransformStream<Uint8Array, Uint8Array>({
    start(controller) {
      parser = multipartParser({
        headers: Object.fromEntries(request.headers),
        maxTotalSize: MAX_ATTACHMENT_REQUEST_BODY_BYTES,
        isFile: () => true,
        onField() {}, onDone() {},
        onFile(part) {
          if (filename !== undefined || part.name !== "file" || part.filename === undefined) return () => {};
          filename = part.filename;
          return chunk => { if (chunk) controller.enqueue(chunk); };
        },
        onError(error) {
          if (error._tag === "ReachedLimit") throw new AttachmentTooLarge();
          throw new InvalidMultipart("Invalid multipart upload");
        },
      });
    },
    transform(chunk) { parser.write(chunk); },
    flush() {
      parser.end();
      if (filename === undefined) throw new InvalidMultipart("Missing file");
    },
  });
  return { get name() { return filename!; }, stream: () => body.pipeThrough(parts) };
}

async function deleteAttachment(draftId: string, attachmentId: string): Promise<Response> {
  if (!await findStagedAttachment(draftId, attachmentId)) return turboStreamResponse("", { status: 404 });
  await removeStagedAttachment(draftId, attachmentId);
  return turboStreamResponse(turboStream("remove", domId("agent_draft_chip", draftId, attachmentId)));
}
