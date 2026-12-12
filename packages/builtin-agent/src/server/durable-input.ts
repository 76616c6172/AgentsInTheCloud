import type { Context } from "@earendil-works/chord";
import type { ImageContent, Models, TextContent } from "@earendil-works/pi-ai";
import { formatDimensionNote, resizeImage } from "@earendil-works/pi-coding-agent";
import { InboxDoc, LiveDoc, type Conversation, type Harness, type InputSubmissionDraft } from "@earendil-works/pi-durable";
import { durableQueueResumeEntry } from "./durable-lifecycle.ts";
import { expandWorkspaceSkillCommand } from "@agents-in-the-cloud/agent/server/skills";
import { listPromptTemplates } from "@agents-in-the-cloud/agent/server/prompt-templates";
import { assertNoTemplateAttachments } from "./durable-codemode-templates.ts";

export type DurableInput = {
  requestId: string;
  text: string;
  attachmentNotes?: readonly string[];
  images?: readonly ImageContent[];
  whenBusy?: InputSubmissionDraft["whenBusy"];
};

export async function submitDurableInput(
  conversation: Conversation,
  workspaceId: string,
  models: Pick<Models, "getModel">,
  input: DurableInput,
  context: Context,
  expand: typeof expandWorkspaceSkillCommand = expandWorkspaceSkillCommand,
  beforeAdmit: () => void = () => {},
) {
  if (input.images?.length || input.attachmentNotes?.length) assertNoTemplateAttachments(input.text, await listPromptTemplates(workspaceId));
  return submitConversationInput(conversation, models, input, context, text => expand(workspaceId, text), beforeAdmit);
}

export async function submitConversationInput(
  conversation: Conversation,
  models: Pick<Models, "getModel">,
  input: DurableInput,
  context: Context,
  expand: (text: string) => Promise<string>,
  beforeAdmit: () => void = () => {},
) {
  if (!input.requestId.trim()) throw new Error("A request ID is required for durable input");
  const text = [input.text.trim(), ...(input.attachmentNotes ?? [])].filter(Boolean).join("\n\n");
  if (!text && !input.images?.length) throw new Error("A message or image is required");
  const agent = await conversation.agent(context);
  const model = agent.model ? models.getModel(agent.model.provider, agent.model.modelId) : undefined;
  if (agent.model && !model) throw new Error(`Model not found: ${agent.model.provider}/${agent.model.modelId}`);
  const content: (TextContent | ImageContent)[] = [];
  if (text) content.push({ type: "text", text: await expand(text) });
  for (const image of input.images ?? []) {
    const resized = await resizeImage(Buffer.from(image.data, "base64"), image.mimeType, model?.inputLimits?.images?.resize);
    if (!resized) throw new Error("The attached image could not be resized to fit the model's image limits");
    content.push({ type: "image", data: resized.data, mimeType: resized.mimeType });
    const note = formatDimensionNote(resized);
    if (note) content.push({ type: "text", text: note });
  }
  if (input.images?.length && model && !model.input.includes("image")) {
    content.push({ type: "text", text: "Current model does not support images. Attached images are retained in history but omitted from this request." });
  }
  beforeAdmit();
  return conversation.submit({ type: "input", requestId: input.requestId, content, whenBusy: input.whenBusy ?? "steer" }, context);
}

export async function cancelDurableInput(harness: Harness, conversation: Conversation, submissionId: string, context: Context): Promise<boolean> {
  const inbox = await harness.snapshot(InboxDoc, conversation.id, context);
  const input = inbox?.items.find(item => String(item.id) === submissionId && item.mode !== "write");
  return input ? await harness.abortSubmission(input.id, context, conversation.id) === "aborted" : false;
}

export async function steerDurableInput(harness: Harness, conversation: Conversation, submissionId: string, context: Context, beforeResume?: () => Promise<void>): Promise<boolean> {
  const outcome = await harness.commit(async tx => {
    const input = (await tx.doc(InboxDoc, conversation.id)).items.find(item => String(item.id) === submissionId);
    if (!input || input.mode === "write") return "gone";
    if (!(await tx.doc(LiveDoc, conversation.id)).run) return "stranded";
    if (input.mode !== "followUp") return "gone";
    input.mode = "steer";
    return "steered";
  }, context);
  if (outcome === "gone") return false;
  if (outcome === "stranded") {
    await beforeResume?.();
    await conversation.submit({ type: "write", entry: { kind: durableQueueResumeEntry.kind, model: [] } }, context);
  }
  return true;
}
