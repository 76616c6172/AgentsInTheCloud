import type { JsonObject } from "@agents-in-the-cloud/core";

const modalCompat = {
  maxTokensField: "max_tokens",
  supportsStore: false,
  supportsDeveloperRole: false,
  supportsReasoningEffort: true,
  thinkingFormat: "openai",
  supportsUsageInStreaming: true,
};

const openAiAstraModels = [
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra" },
  { id: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
];
const astra62Cost = {
  input: 8,
  output: 40,
  cacheRead: 0.4,
  cacheWrite: 10,
  tiers: [{ inputTokensAbove: 272000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }],
};

const astra62ImageResize = {
  maxWidth: 2000,
  maxHeight: 2000,
  maxBytes: 4718592,
  jpegQuality: 80,
};

const modalProviders: JsonObject = {
  modal: {
    name: "Modal · DeepSeek",
    baseUrl: "https://76616c6172--ep-pal-deepseek-v4-1-flash-server.us-west.modal.direct/v1",
    api: "openai-completions",
    authHeader: true,
    compat: modalCompat,
    models: [{
      id: "deepseek-ai/DeepSeek-V4.1-Flash",
      name: "DeepSeek V4.1 Flash · Modal",
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 1048576,
      maxTokens: 8192,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
  },
  "modal-kimi": {
    name: "Modal · Kimi K3",
    baseUrl: "https://76616c6172--ep-pi-kimi-k3-server.us-west.modal.direct/v1",
    api: "openai-completions",
    authHeader: true,
    compat: modalCompat,
    models: [{
      id: "moonshotai/Kimi-K3",
      name: "Kimi K3 · Modal",
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 1048576,
      maxTokens: 8192,
      thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, high: "high", xhigh: null, max: "max" },
      cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3 },
    }],
  },
  "modal-glm": {
    name: "Modal · GLM-5.4",
    baseUrl: "https://76616c6172--ep-glm-5-4-server.us-west.modal.direct/v1",
    api: "openai-completions",
    authHeader: true,
    compat: modalCompat,
    models: [{
      id: "zai-org/GLM-5.4",
      name: "GLM-5.4 · Modal",
      reasoning: true,
      input: ["text"],
      contextWindow: 1048576,
      maxTokens: 8192,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
  },
};

export const noxModelProviders: JsonObject = {
  ...modalProviders,
  google: {
    models: [{
      id: "gemini-4-neon",
      name: "Gemini 4 Neon",
      api: "google-generative-ai",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 1048576,
      maxTokens: 65536,
      thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: null },
      cost: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 },
    }],
  },
  openai: {
    models: openAiAstraModels.map((model) => ({
      ...model,
      api: "openai-responses",
      baseUrl: "https://api.openai.com/v1",
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 272000,
      maxTokens: 128000,
      thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
      compat: {
        supportsStrictMode: true,
        supportsOpenAIGrammarTools: true,
        supportsAdditionalTools: true,
        supportsToolSearch: true,
        supportsMidConvoSystemMessages: true,
        supportsExplicitPromptCacheMode: true,
        supportsMidConvoEffort: true,
      },
      inputLimits: {
        maxRequestBytes: 536870912,
        images: { maxPerRequest: 1500, resize: astra62ImageResize },
      },
      cost: astra62Cost,
    })),
  },
  "openai-codex": {
    models: openAiAstraModels.map((model) => ({
      ...model,
      api: "openai-codex-responses",
      baseUrl: "https://chatgpt.com/backend-api",
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 272000,
      maxTokens: 128000,
      thinkingLevelMap: { off: null, minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
      compat: {
        supportsOpenAIGrammarTools: true,
        supportsAdditionalTools: true,
        supportsToolSearch: true,
        supportsMidConvoSystemMessages: true,
        supportsMidConvoEffort: true,
      },
      inputLimits: {
        images: { resize: astra62ImageResize },
      },
      cost: astra62Cost,
    })),
  },
  "github-copilot": {
    models: [{
      id: "gpt-6.2-astra",
      name: "GPT-6.2 Astra",
      api: "openai-responses",
      baseUrl: "https://api.individual.githubcopilot.com",
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 1050000,
      maxTokens: 128000,
      headers: {
        "User-Agent": "GitHubCopilotChat/0.35.0",
        "Editor-Version": "vscode/1.107.0",
        "Editor-Plugin-Version": "copilot-chat/0.35.0",
        "Copilot-Integration-Id": "vscode-chat",
      },
      thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
      compat: {
        supportsStrictMode: true,
        supportsMidConvoSystemMessages: true,
        supportsAdditionalTools: true,
        supportsOpenAIGrammarTools: true,
        supportsMidConvoEffort: true,
      },
      inputLimits: {
        images: { resize: astra62ImageResize },
      },
      cost: astra62Cost,
    }],
  },
};

export function isModalProvider(provider: string): boolean {
  return Object.hasOwn(modalProviders, provider);
}
