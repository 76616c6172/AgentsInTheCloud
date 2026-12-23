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

const nousAion35 = {
  reasoning: true,
  input: ["text"],
  contextWindow: 262144,
  maxTokens: 32768,
  thinkingLevelMap: { off: null, minimal: null, low: "low", medium: null, high: "high", max: "max" },
};
const nousAionMiniCost = { input: 0.7, output: 1.4, cacheRead: 0.18, cacheWrite: 0 };
const nousTerra = {
  reasoning: true,
  input: ["text", "image"],
  contextWindow: 1050000,
  maxTokens: 128000,
  thinkingLevelMap: { off: "none", minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  cost: { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
};

export const nousDefaultModels: (JsonObject & { id: string })[] = [
  { ...nousAion35, id: "aion-labs/aion-3.5", name: "Aion 3.5 · Nous", cost: { input: 3, output: 6, cacheRead: 0.75, cacheWrite: 0 } },
  { ...nousAion35, id: "aion-labs/aion-3.5-mini", name: "Aion 3.5 Mini · Nous", cost: nousAionMiniCost },
  {
    id: "aion-labs/aion-3.0-mini",
    name: "Aion 3.0 Mini · Nous",
    reasoning: true,
    input: ["text"],
    contextWindow: 131072,
    maxTokens: 32768,
    compat: { supportsReasoningEffort: false },
    thinkingLevelMap: { off: null, minimal: null, low: null, medium: "medium", high: null },
    cost: nousAionMiniCost,
  },
  { ...nousTerra, id: "openai/gpt-6.1-terra", name: "GPT-6.1 Terra · Nous" },
  {
    ...nousTerra,
    id: "openai/gpt-6.1-terra-pro",
    name: "GPT-6.1 Terra Pro · Nous",
    thinkingLevelMap: { ...nousTerra.thinkingLevelMap, off: null },
  },
];

export const noxModelProviders: JsonObject = {
  ...modalProviders,
  nous: {
    name: "Nous Research",
    baseUrl: "https://inference-api.nousresearch.com/v1",
    api: "openai-completions",
    compat: { maxTokensField: "max_tokens", supportsStore: false },
    models: [
      ...nousDefaultModels,
      { ...nousTerra, id: "~openai/gpt-terra-latest", name: "GPT Terra Latest · Nous" },
    ],
  },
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
