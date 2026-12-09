export { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { createRegistry, ROOT_CONVERSATION_ID, type ToolExecutionApi } from "@earendil-works/pi-durable";

function unsupported(): never {
  throw new Error("Hub tool fixture does not run durable tasks");
}

export const dummyToolApi: ToolExecutionApi = {
  conversationId: ROOT_CONVERSATION_ID,
  callId: "test-call",
  get taskId() { return unsupported(); },
  registry: createRegistry().snapshot(),
  models: createModels(),
  env: undefined,
  now: () => 0,
  outputWindow: undefined,
  output() {},
  retainedOutput: () => ({ text: "", truncated: false }),
  diagnostic() {},
  async details() {},
  agent: unsupported,
  commit: unsupported,
  memo: unsupported,
  createTask: unsupported,
  getTask: unsupported,
  waitForTask: unsupported,
  conversation: unsupported,
  executeTool: unsupported,
  watchDoc: unsupported,
  snapshot: unsupported,
  snapshotAsOf: unsupported,
};
