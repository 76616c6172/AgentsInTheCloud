export const DEFAULT_MAX_REQUEST_BODY_BYTES = 128 * 1024 ** 2;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 ** 3;
export const MAX_ATTACHMENT_REQUEST_BODY_BYTES = MAX_ATTACHMENT_BYTES + 64 * 1024;
export const attachmentSizeMessage = "Files must be 10 GiB or smaller.";

const maxInlineImageBytes = 20 * 1024 ** 2;

export function canInlineAttachmentImage(attachment: { size: number; isImage: boolean }): boolean {
  return attachment.isImage && attachment.size <= maxInlineImageBytes;
}

export function validDraftId(draftId: string): boolean {
  return /^[a-zA-Z0-9_-]{8,80}$/.test(draftId);
}

export function isLargeAttachmentUploadRequest(method: string, pathname: string): boolean {
  const match = /^\/agent-attachment-drafts\/([^/]+)\/attachments$/.exec(pathname);
  return method === "POST" && !!match && validDraftId(match[1]!);
}

export async function limitRequestBody(request: Request, attachment: boolean, defaultLimit = DEFAULT_MAX_REQUEST_BODY_BYTES): Promise<Request | Response> {
  const multipart = attachment && /^multipart\/form-data\b/i.test(request.headers.get("content-type") ?? "") && !new URL(request.url).searchParams.has("filename");
  const limit = attachment ? (multipart ? MAX_ATTACHMENT_REQUEST_BODY_BYTES : MAX_ATTACHMENT_BYTES) : defaultLimit;
  const length = request.headers.get("content-length");
  if (length !== null && Number(length) > limit) return new Response(attachment ? attachmentSizeMessage : "Request body too large", { status: 413 });
  if (attachment || !request.body) return request;

  const buffer = new Bun.ArrayBufferSink();
  buffer.start();
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > limit) return new Response("Request body too large", { status: 413 });
    buffer.write(chunk);
  }
  const headers = new Headers(request.headers);
  headers.delete("transfer-encoding");
  headers.set("content-length", String(size));
  return new Request(request, { body: buffer.end(), headers });
}
