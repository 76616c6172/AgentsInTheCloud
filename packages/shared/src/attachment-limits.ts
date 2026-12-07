export const MAX_ATTACHMENT_BYTES = 10 * 1024 ** 3;
export const MAX_ATTACHMENT_REQUEST_BODY_BYTES = MAX_ATTACHMENT_BYTES + 64 * 1024;
const maxInlineImageBytes = 20 * 1024 ** 2;

export function canInlineAttachmentImage(attachment: { size: number; isImage: boolean }): boolean {
  return attachment.isImage && attachment.size <= maxInlineImageBytes;
}

export const attachmentSizeMessage = "Files must be 10 GiB or smaller.";
