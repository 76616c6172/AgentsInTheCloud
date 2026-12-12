import { extensionOf, imageMimeByExtension } from "@agents-in-the-cloud/shared/file-metadata";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { attachmentSizeMessage, canInlineAttachmentImage, MAX_ATTACHMENT_BYTES, validDraftId } from "@agents-in-the-cloud/shared/attachment-limits";
import { dirname, join } from "node:path";
import { getAgentsInTheCloudRuntimeContext, isNotFoundError, shellQuote, withCommandSignal } from "@agents-in-the-cloud/core";
import { execWorkspaceShell } from "@agents-in-the-cloud/workspace";
import type { WorkspaceAgentInput } from "@agents-in-the-cloud/shared";
type ImageRef = WorkspaceAgentInput["images"][number];

export interface StagedAttachment {
  id: string;
  name: string;
  path: string;
  size: number;
  isImage: boolean;
}

export interface DeliveredAttachments {
  images: ImageRef[];
  attachmentNotes: string[];
}

export function attachmentDraftsDir(): string {
  return join(getAgentsInTheCloudRuntimeContext().agentsInTheCloudDataDir, "agent-attachment-drafts");
}

export function attachmentDraftDir(draftId: string): string {
  return join(attachmentDraftsDir(), draftId);
}

export { validDraftId };

export function agentAttachmentDraftId(workspaceId: string, agentId: string): string {
  const digest = createHash("sha256").update(JSON.stringify([workspaceId, agentId])).digest("hex");
  return `agent-${digest}`;
}

export function validAttachmentId(attachmentId: string): boolean {
  return /^[a-f0-9-]{8,40}$/.test(attachmentId);
}

export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "file";
  if (base === "." || base === "..") return "file";
  return base.replace(/[^a-zA-Z0-9._ ()-]/g, "_").slice(0, 120) || "file";
}

export class AttachmentTooLarge extends Error {
  constructor() { super(attachmentSizeMessage); }
}

interface UploadFile {
  readonly name: string;
  readonly size?: number;
  stream(): ReadableStream<Uint8Array>;
}

export async function stageAttachment(draftId: string, file: UploadFile, maxBytes = MAX_ATTACHMENT_BYTES): Promise<StagedAttachment> {
  if (!validDraftId(draftId)) throw new Error(`invalid attachment draft id: ${draftId}`);
  if (file.size !== undefined && file.size > maxBytes) throw new AttachmentTooLarge();
  const id = crypto.randomUUID();
  const dir = join(attachmentDraftDir(draftId), id);
  const partial = join(attachmentDraftsDir(), `${id}.upload`);
  const body = join(partial, "body");
  let size = 0;
  await mkdir(attachmentDraftDir(draftId), { recursive: true });
  await mkdir(partial);
  try {
    await pipeline(async function* () {
      for await (const chunk of file.stream()) {
        size += chunk.byteLength;
        if (size > maxBytes) throw new AttachmentTooLarge();
        yield chunk;
      }
    }, createWriteStream(body));
    const name = sanitizeFilename(file.name);
    await rename(body, join(partial, name));
    await rename(partial, dir);
    return { id, name, path: join(dir, name), size, isImage: Boolean(imageMimeByExtension[extensionOf(name)]) };
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw error;
  }
}

export async function findStagedAttachment(draftId: string, attachmentId: string): Promise<StagedAttachment | undefined> {
  if (!validDraftId(draftId) || !validAttachmentId(attachmentId)) return undefined;
  const dir = join(attachmentDraftDir(draftId), attachmentId);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (isNotFoundError(error)) return undefined;
    throw error;
  }
  const [name] = names;
  if (!name) return undefined;
  const path = join(dir, name);
  const file = Bun.file(path);
  return { id: attachmentId, name, path, size: file.size, isImage: Boolean(imageMimeByExtension[extensionOf(name)]) };
}

export async function listStagedAttachments(draftId: string): Promise<StagedAttachment[]> {
  if (!validDraftId(draftId)) return [];
  let entries: string[];
  try {
    entries = await readdir(attachmentDraftDir(draftId));
  } catch (error) {
    if (isNotFoundError(error)) return [];
    throw error;
  }
  const attachments: StagedAttachment[] = [];
  for (const attachmentId of entries) {
    const staged = await findStagedAttachment(draftId, attachmentId);
    if (staged) attachments.push(staged);
  }
  return attachments;
}

export async function removeStagedAttachment(draftId: string, attachmentId: string): Promise<void> {
  if (!validDraftId(draftId) || !validAttachmentId(attachmentId)) throw new Error("invalid staged attachment id");
  await rm(join(attachmentDraftDir(draftId), attachmentId), { recursive: true, force: true });
}

export async function removeStagedAttachments(draftId: string, attachmentIds: readonly string[]): Promise<void> {
  await Promise.all(attachmentIds.map(async (attachmentId) => await removeStagedAttachment(draftId, attachmentId)));
}

export async function removeAttachmentDraft(draftId: string): Promise<void> {
  if (!validDraftId(draftId)) throw new Error(`invalid attachment draft id: ${draftId}`);
  await rm(attachmentDraftDir(draftId), { recursive: true, force: true });
}

export async function moveAttachmentDraft(sourceDraftId: string, targetDraftId: string): Promise<void> {
  if (!validDraftId(sourceDraftId) || !validDraftId(targetDraftId)) throw new Error("invalid attachment draft id");
  if ((await listStagedAttachments(sourceDraftId)).length === 0) return;
  await rename(attachmentDraftDir(sourceDraftId), attachmentDraftDir(targetDraftId));
}

export function deliverAttachmentDraft(workspaceId: string, draftId: string, attachmentIds?: string[]): Promise<DeliveredAttachments> {
  return deliverAttachmentDraftTo(async () => workspaceId, draftId, attachmentIds);
}

export async function deliverAttachmentDraftTo(ensureWorkspace: () => Promise<string>, draftId: string, attachmentIds?: string[]): Promise<DeliveredAttachments> {
  const staged = attachmentIds
    ? await Promise.all(attachmentIds.map(async (attachmentId) => {
      const attachment = await findStagedAttachment(draftId, attachmentId);
      if (!attachment) throw new Error(`attachment not found: ${attachmentId}`);
      return attachment;
    }))
    : await listStagedAttachments(draftId);

  const images: ImageRef[] = [];
  const attachmentNotes: string[] = [];
  let workspaceId: string | undefined;
  for (const attachment of staged) {
    if (canInlineAttachmentImage(attachment)) {
      const data = await readFile(attachment.path);
      images.push({ mimeType: imageMimeByExtension[extensionOf(attachment.name)]!, data: data.toString("base64") });
    } else {
      workspaceId ??= await ensureWorkspace();
      attachmentNotes.push(await deliverFileAttachment(workspaceId, attachment));
    }
  }
  return { images, attachmentNotes };
}

async function deliverFileAttachment(workspaceId: string, staged: StagedAttachment): Promise<string> {
  const target = `/tmp/agents-in-the-cloud-attachments/${staged.name}`;
  await copyAttachmentIntoWorkspace(workspaceId, staged, target);
  return `[Attached file copied into the workspace at ${target}]`;
}

async function* attachmentBytes(path: string) {
  yield* createReadStream(path, { highWaterMark: 64 * 1024 });
}

export async function copyAttachmentIntoWorkspace(workspaceId: string, staged: StagedAttachment, target: string, exec = execWorkspaceShell): Promise<void> {
  const directory = dirname(target);
  const temp = shellQuote(join(directory, `.attachment.${crypto.randomUUID()}`));
  try {
    const result = await exec(workspaceId, `set -eC
mkdir -p -- ${shellQuote(directory)}
umask 077
cat > ${temp}
test "$(stat -c %s -- ${temp})" -eq ${staged.size}
mv -fT -- ${temp} ${shellQuote(target)}`, { stdin: attachmentBytes(staged.path) });
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || `could not copy attachment ${staged.name} into workspace`);
  } catch (error) {
    await withCommandSignal(AbortSignal.timeout(10_000), () => exec(workspaceId, `rm -f -- ${temp}`)).catch(cleanupError => console.warn(cleanupError));
    throw error;
  }
}
