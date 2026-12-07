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

export async function limitRequestBody<T extends Response | undefined>(request: Request, attachment: boolean, handle: (request: Request) => Promise<T>, defaultLimit = DEFAULT_MAX_REQUEST_BODY_BYTES): Promise<T | Response> {
  const multipart = attachment && /^multipart\/form-data\b/i.test(request.headers.get("content-type") ?? "") && !new URL(request.url).searchParams.has("filename");
  const limit = attachment ? (multipart ? MAX_ATTACHMENT_REQUEST_BODY_BYTES : MAX_ATTACHMENT_BYTES) : defaultLimit;
  const length = request.headers.get("content-length");
  if (length !== null && Number(length) > limit) return new Response(attachment ? attachmentSizeMessage : "Request body too large", { status: 413 });
  if (attachment || !request.body) return handle(request);

  const reader = request.body.getReader();
  const overflow = new AbortController();
  let size = 0;
  async function read() {
    const chunk = await reader.read();
    if (chunk.done) return chunk;
    size += chunk.value.byteLength;
    if (size > limit) {
      const error = new Error("Request body too large");
      overflow.abort(error);
      await reader.cancel(error);
      throw error;
    }
    return chunk;
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await read();
      if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
  }, { highWaterMark: 0 });
  try {
    const response = await handle(new Request(request, { body, signal: AbortSignal.any([request.signal, overflow.signal]) }));
    while (!(await read()).done) continue;
    overflow.signal.throwIfAborted();
    return response;
  } catch (error) {
    if (!overflow.signal.aborted) throw error;
    return new Response("Request body too large", { status: 413 });
  } finally {
    reader.releaseLock();
  }
}
