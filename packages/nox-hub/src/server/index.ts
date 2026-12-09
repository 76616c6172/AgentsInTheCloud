import { existsSync } from "node:fs";
import { registerAgentToolPresentations } from "@agents-in-the-cloud/agent/server";
import type { WorkspaceModule } from "@agents-in-the-cloud/shared";
import { configureHubHost, maybeHubHost, type HubHostBridge } from "./bridge.ts";
import { hubComposerControlRegions, hubHostId, noxHubIconHtml } from "./render.ts";
import { createHubRouteHandler } from "./routes.ts";
import { hubJournalDirectory, HubRuntime, hubWorkspaceSyntheticId, type HubThreadSummary } from "./runtime.ts";
import { hubToolPresentations } from "./tool-presentation.ts";

export { configureHubHost, type HubHostBridge, type HubProjectSummary, type HubTemplateSummary, type HubWorkspaceState, type HubWorkspaceSummary, type HubWorkspaceDeleteResult, type HubCreateWorkspaceOptions, type HubCreatedWorkspace, type HubWaitOptions, type HubWaitResult } from "./bridge.ts";
export { HubContainerPool, createDockerHubContainerBackend, type HubContainerBackend } from "./container-pool.ts";
export { hubHostId, noxHubIconHtml } from "./render.ts";
export { HubRuntime, hubWorkspaceSyntheticId, type HubThreadSummary } from "./runtime.ts";
export { createHubTools, hubInstructionsForProject, hubSystemPrompt } from "./tools.ts";
export { createHubContainerTools } from "./workspace-tools.ts";
export { selectHubDefaultModel, selectHubThinkingLevel, resolveHubDefaults } from "./model-selection.ts";
export { formatTranscriptForHub, latestAssistantSnippet, answerTranscriptQuestion } from "./transcript-summary.ts";

let runtimePromise: Promise<HubRuntime> | undefined;
let cachedHubThreads: readonly HubThreadSummary[] = [];
let lastHubThreadsSignature = "";
let unwatchRuntimeStatus: (() => void) | undefined;
let refreshInFlight: Promise<void> | undefined;
let refreshQueued = false;

export function currentHubSidebarThreads(): readonly HubThreadSummary[] {
  return cachedHubThreads;
}

function hubThreadsSignature(threads: readonly HubThreadSummary[]): string {
  return JSON.stringify(threads.map((t) => [
    t.threadId,
    t.title,
    t.busy,
    t.requestingAttention,
    t.projectId ?? "",
    t.launchedWorkspaceIds,
    t.updatedAt,
  ]));
}

async function syncHubSidebarThreads(runtime: HubRuntime): Promise<void> {
  if (refreshInFlight) {
    refreshQueued = true;
    await refreshInFlight;
    return;
  }
  refreshInFlight = (async () => {
    try {
      do {
        refreshQueued = false;
        const threads = await runtime.listThreads();
        const signature = hubThreadsSignature(threads);
        cachedHubThreads = threads;
        if (signature !== lastHubThreadsSignature) {
          lastHubThreadsSignature = signature;
          maybeHubHost()?.invalidateShell?.();
        }
      } while (refreshQueued);
    } finally {
      refreshInFlight = undefined;
    }
  })();
  await refreshInFlight;
}

function getHubRuntime(): Promise<HubRuntime> {
  return runtimePromise ??= HubRuntime.open({
    renderThreadControls: (threadId, busy) => hubComposerControlRegions(threadId, busy),
  }).then(async (runtime) => {
    unwatchRuntimeStatus?.();
    unwatchRuntimeStatus = runtime.subscribeStatus(() => {
      void syncHubSidebarThreads(runtime).catch(() => {});
    });
    await syncHubSidebarThreads(runtime);
    return runtime;
  }).catch((error) => {
    runtimePromise = undefined;
    throw error;
  });
}

const threadParam = [{ name: "threadId", in: "path", required: true, schema: { type: "string" } }];

export const agentsInTheCloudServerModule: WorkspaceModule = {
  id: "nox-hub",
  staticFiles: {
    "/nox-hub.css": { url: new URL("../client/hub.css", import.meta.url), contentType: "text/css; charset=utf-8" },
  },
  initialize(context) {
    registerAgentToolPresentations(hubToolPresentations);
    context.onWorkspaceRemoved(async workspaceId => {
      if (!runtimePromise && !existsSync(hubJournalDirectory())) return;
      await (await getHubRuntime()).pruneDeletedWorkspace(workspaceId);
    });
    context.events.on("agents_in_the_cloud_host_stopping", async () => {
      unwatchRuntimeStatus?.();
      unwatchRuntimeStatus = undefined;
      cachedHubThreads = [];
      lastHubThreadsSignature = "";
      const pending = runtimePromise;
      runtimePromise = undefined;
      if (pending) await (await pending).dispose();
    });
  },
  cableChannels: [{
    name: "nox-hub",
    async subscribe(identifier, listener, _events, shown) {
      if (identifier.channel !== "module" || identifier.name !== "nox-hub") {
        throw new Error("Invalid Hub channel identifier");
      }
      const runtime = await getHubRuntime();
      const threadId = identifier.params.threadId;
      if (!threadId) {
        await syncHubSidebarThreads(runtime);
        listener("");
        return { unsubscribe() {} };
      }
      return await runtime.subscribeThread(threadId, listener, shown);
    },
  }],
  routes: [{ handle: createHubRouteHandler(getHubRuntime, syncHubSidebarThreads) }],
  openApiPaths: {
    "/hub": { get: { summary: "Open Hub orchestrator (active thread)", responses: { "200": { description: "Hub HTML, Turbo Stream, or JSON snapshot" } } } },
    "/hub/threads": {
      get: { summary: "List Hub orchestrator threads", responses: { "200": { description: "Hub threads and status" } } },
      post: { summary: "Create a new Hub orchestrator thread", responses: { "201": { description: "Created Hub thread" } } },
    },
    "/hub/threads/{threadId}/messages": {
      post: {
        summary: "Send a message to a Hub orchestrator thread",
        parameters: threadParam,
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["text"], properties: { text: { type: "string" }, whenBusy: { type: "string", enum: ["followUp", "steer"] } } } } } },
        responses: { "202": { description: "Message queued for Hub" } },
      },
    },
    "/hub/threads/{threadId}/abort": {
      post: { summary: "Stop Hub's current turn", parameters: threadParam, responses: { "200": { description: "Stopped" } } },
    },
    "/hub/threads/{threadId}/model": {
      post: { summary: "Select Hub's model", parameters: threadParam, responses: { "200": { description: "Model updated" } } },
    },
    "/hub/threads/{threadId}/thinking-level": {
      post: { summary: "Select Hub's thinking level", parameters: threadParam, responses: { "200": { description: "Thinking level updated" } } },
    },
    "/hub/threads/{threadId}/project": {
      post: { summary: "Scope a Hub thread to a project (or clear project scope)", parameters: threadParam, responses: { "200": { description: "Project scope updated" } } },
    },
    "/hub/threads/{threadId}/delete": {
      post: { summary: "Delete a Hub thread", parameters: threadParam, responses: { "200": { description: "Deleted" } } },
    },
  },
};
