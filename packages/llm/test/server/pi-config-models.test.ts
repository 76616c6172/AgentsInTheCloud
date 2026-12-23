import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCustomModelsJson, getEnabledModels, loginPiOAuthProvider, setCustomModelsJson, setEnabledModels, validateModelProviderApiKey } from "../../src/server/pi-config-models.ts";
import { defaultProviderModels } from "../../src/server/hardcoded-provider-knowledge.ts";
import { isModalProvider } from "../../src/server/nox-model-providers.ts";
import { updateJsonSettings } from "@agents-in-the-cloud/core/json-settings";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
let dataDir: string;
beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "agents-in-the-cloud-llm-models-"));
  process.env.ATELIER_DATA_DIR = dataDir;
});
afterEach(async () => {
  delete process.env.ATELIER_DATA_DIR;
  await rm(dataDir, { recursive: true, force: true });
});

describe("API key validation", () => {
  test("OpenCode Go probes carry the session header OpenCode requires for routing", async () => {
    const realFetch = globalThis.fetch;
    const sessions: (string | null)[] = [];
    globalThis.fetch = Object.assign(async (input: URL | RequestInfo, init?: RequestInit) => {
      sessions.push(new Request(input, init).headers.get("x-opencode-session"));
      return Response.json({ type: "MissingSessionID" }, { status: 400 });
    }, { preconnect: realFetch.preconnect });
    try {
      await expect(validateModelProviderApiKey("opencode-go", "test-key")).rejects.toThrow();
      await expect(validateModelProviderApiKey("opencode-go", "test-key")).rejects.toThrow();
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(sessions.length).toBeGreaterThanOrEqual(2);
    for (const session of sessions) expect(session).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(sessions).size).toBeGreaterThan(1);
  });

  test("Google API key validation probes Gemini 4 Neon with x-goog-api-key instead of retired models", async () => {
    const realFetch = globalThis.fetch;
    const requests: { url: string; apiKey: string | null }[] = [];
    globalThis.fetch = Object.assign(async (input: URL | RequestInfo, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push({ url: request.url, apiKey: request.headers.get("x-goog-api-key") });
      return Response.json({ error: { code: 400, message: "API key not valid." } }, { status: 400 });
    }, { preconnect: realFetch.preconnect });
    try {
      await expect(validateModelProviderApiKey("google", "AQ.test-key")).rejects.toThrow();
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(requests.length).toBeGreaterThanOrEqual(1);
    for (const entry of requests) {
      expect(entry.url).toContain("https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:");
      expect(entry.apiKey).toBe("AQ.test-key");
    }
  });
});

describe("enabled model storage", () => {
  test("reads the older saved list and writes enabledModels without losing other settings", async () => {
    const path = join(dataDir, "pi-config", "models.json");
    const model = { provider: "example", id: "first", label: "First" };
    await updateJsonSettings(path, stored => {
      stored.picker = [model];
      stored.otherOwner = { retained: true };
    });
    expect(await getEnabledModels()).toEqual([model]);
    await setEnabledModels([model]);
    const saved = JSON.parse(await readFile(path, "utf8"));
    expect(saved.enabledModels).toEqual([model]);
    expect(saved.picker).toBeUndefined();
    expect(saved.otherOwner).toEqual({ retained: true });
  });

  test("an explicitly empty enabled list takes precedence over the older saved list", async () => {
    const path = join(dataDir, "pi-config", "models.json");
    await updateJsonSettings(path, stored => {
      stored.enabledModels = [];
      stored.picker = [{ provider: "example", id: "old", label: "Old" }];
    });
    expect(await getEnabledModels()).toEqual([]);
    await setEnabledModels([]);
    expect(JSON.parse(await readFile(path, "utf8")).enabledModels).toEqual([]);
    expect(JSON.parse(await readFile(path, "utf8")).picker).toBeUndefined();
  });
});

describe("custom Pi model configuration", () => {
  test("without custom configuration, the catalogue is Pi's own, through refresh too", async () => {
    await setCustomModelsJson("");
    expect(await getCustomModelsJson()).toBe("");
    const runtime = await ModelRuntime.create({ modelsPath: join(dataDir, "pi-config", "models.json"), allowModelNetwork: false, refreshOnCreate: false });
    const official = await ModelRuntime.create({ modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    for (const model of official.getModels()) expect(runtime.getModel(model.provider, model.id)).toEqual(model);
    await runtime.refresh({ allowNetwork: false });
    for (const model of official.getModels()) expect(runtime.getModel(model.provider, model.id)).toEqual(model);
  });

  test("ships GLM-5.4 as a separately authenticated Modal model for Pi", async () => {
    await setCustomModelsJson("");
    const modelsPath = join(dataDir, "pi-config", "models.json");
    const runtime = await ModelRuntime.create({ modelsPath, authPath: join(dataDir, "pi-config", "auth.json"), allowModelNetwork: false, refreshOnCreate: false });
    expect(isModalProvider("modal")).toBe(true);
    expect(isModalProvider("modal-kimi")).toBe(true);
    expect(isModalProvider("modal-glm")).toBe(true);
    expect(runtime.getModel("modal-glm", "zai-org/GLM-5.4")).toMatchObject({
      name: "GLM-5.4 · Modal",
      api: "openai-completions",
      baseUrl: "https://76616c6172--ep-glm-5-4-server.us-west.modal.direct/v1",
      compat: { maxTokensField: "max_tokens", supportsDeveloperRole: false },
    });
    expect(runtime.getProviderAuthStatus("modal-glm").configured).toBe(false);

    const key = "wk-test.ws-test";
    await runtime.login("modal-glm", "api_key", { prompt: async () => key, notify: () => {} });
    expect(runtime.getProviderAuthStatus("modal-glm").configured).toBe(true);
    expect(runtime.getProviderAuthStatus("modal").configured).toBe(false);
    expect(runtime.getProviderAuthStatus("modal-kimi").configured).toBe(false);
    expect(await readFile(modelsPath, "utf8")).not.toContain(key);
  });

  test("one Nous API key unlocks the five pinned models and the optional Terra alias", async () => {
    await setCustomModelsJson("");
    const modelsPath = join(dataDir, "pi-config", "models.json");
    const runtime = await ModelRuntime.create({ modelsPath, authPath: join(dataDir, "pi-config", "auth.json"), allowModelNetwork: false, refreshOnCreate: false });
    expect(runtime.getProviders().find(({ id }) => id === "nous")?.auth.apiKey?.login).toBeDefined();
    expect(await runtime.getAvailable("nous")).toHaveLength(0);

    const key = "sk-nous-test-key";
    await runtime.login("nous", "api_key", { prompt: async () => key, notify: () => {} });
    const available = await runtime.getAvailable("nous");
    expect(available).toHaveLength(6);
    expect(available.some(model => model.id === "~openai/gpt-terra-latest")).toBe(true);
    expect(defaultProviderModels("nous", available).map(model => model.id)).toEqual([
      "aion-labs/aion-3.5", "aion-labs/aion-3.5-mini", "aion-labs/aion-3.0-mini", "openai/gpt-6.1-terra", "openai/gpt-6.1-terra-pro",
    ]);
    for (const model of available) {
      expect(model).toMatchObject({ provider: "nous", api: "openai-completions", baseUrl: "https://inference-api.nousresearch.com/v1", compat: { maxTokensField: "max_tokens" } });
    }
    expect(await readFile(modelsPath, "utf8")).not.toContain(key);
    await runtime.logout("nous");
    expect(await runtime.getAvailable("nous")).toHaveLength(0);
  });

  test("ships Astra 6.2 and 6.3 only on their supported providers without changing provider auth", async () => {
    await setCustomModelsJson("");
    const runtime = await ModelRuntime.create({ modelsPath: join(dataDir, "pi-config", "models.json"), allowModelNetwork: false, refreshOnCreate: false });
    expect(runtime.getError()).toBeUndefined();
    expect(runtime.getModel("openai", "gpt-6.2-astra")).toMatchObject({
      name: "GPT-6.2 Astra",
      api: "openai-responses",
      baseUrl: "https://api.openai.com/v1",
      contextWindow: 272000,
      maxTokens: 128000,
    });
    expect(runtime.getModel("openai-codex", "gpt-6.2-astra")).toMatchObject({
      name: "GPT-6.2 Astra",
      api: "openai-codex-responses",
      baseUrl: "https://chatgpt.com/backend-api",
      contextWindow: 272000,
      maxTokens: 128000,
    });
    expect(runtime.getModel("github-copilot", "gpt-6.2-astra")).toMatchObject({
      name: "GPT-6.2 Astra",
      api: "openai-responses",
      baseUrl: "https://api.individual.githubcopilot.com",
      contextWindow: 1050000,
      maxTokens: 128000,
    });
    for (const provider of ["openai", "openai-codex"]) {
      expect(runtime.getModel(provider, "gpt-6.3-astra")).toMatchObject({
        name: "GPT-6.3 Astra",
        api: provider === "openai" ? "openai-responses" : "openai-codex-responses",
        contextWindow: 272000,
        maxTokens: 128000,
        thinkingLevelMap: { off: null, minimal: provider === "openai" ? null : "low", max: "max" },
      });
    }
    expect(runtime.getModel("github-copilot", "gpt-6.3-astra")).toBeUndefined();
    expect(isModalProvider("openai")).toBe(false);
    expect(isModalProvider("openai-codex")).toBe(false);
    expect(isModalProvider("github-copilot")).toBe(false);
    expect(isModalProvider("google")).toBe(false);
  });

  test("explicit Sol overrides and other provider settings are preserved alongside shipped Astra 6.2", async () => {
    const providers = { "openai-codex": { modelOverrides: { "gpt-6.1-sol": { contextWindow: 400000, maxTokens: 64000 }, "gpt-6-luna": { contextWindow: 100000 } } } };
    await setCustomModelsJson(JSON.stringify({ providers }));
    expect(JSON.parse(await getCustomModelsJson())).toEqual({ providers });
    const runtime = await ModelRuntime.create({ modelsPath: join(dataDir, "pi-config", "models.json"), allowModelNetwork: false, refreshOnCreate: false });
    expect(runtime.getModel("openai-codex", "gpt-6.1-sol")).toMatchObject({ contextWindow: 400000, maxTokens: 64000 });
    expect(runtime.getModel("openai-codex", "gpt-6-luna")!.contextWindow).toBe(100000);
    expect(runtime.getModel("openai-codex", "gpt-6.2-astra")?.name).toBe("GPT-6.2 Astra");
    await setCustomModelsJson("");
    await runtime.refresh({ allowNetwork: false });
    expect(runtime.getModel("openai-codex", "gpt-6.1-sol")!.contextWindow).toBe(500000);
    expect(runtime.getModel("openai-codex", "gpt-6.2-astra")?.name).toBe("GPT-6.2 Astra");
  });
  test("rejects malformed JSON and invalid Pi model definitions without replacing saved configuration", async () => {
    const valid = JSON.stringify({ providers: { "openai-codex": { models: [{ id: "future-model" }] } } });
    await setCustomModelsJson(valid);

    expect(setCustomModelsJson("{ broken")).rejects.toThrow("Invalid JSON");
    expect(setCustomModelsJson(JSON.stringify({ providers: { "openai-codex": { models: [{ id: 42 }] } } }))).rejects.toThrow("must be string");
    expect(JSON.parse(await getCustomModelsJson())).toEqual(JSON.parse(valid));
  });

  test("retains pasted definitions but omits models supplied by the official catalogue", async () => {
    const source = JSON.stringify({
      providers: {
        "openai-codex": {
          models: [
            { id: "gpt-6.1-sol", name: "Stale custom copy" },
            { id: "future-model", name: "Future model" },
          ],
        },
      },
    });

    const result = await setCustomModelsJson(source);
    const effective = JSON.parse(await readFile(join(dataDir, "pi-config", "models.json"), "utf8"));

    expect(result.skippedOfficialModels).toEqual([{ provider: "openai-codex", id: "gpt-6.1-sol" }]);
    expect(effective.providers["openai-codex"].models.map((entry: { id: string }) => entry.id)).toEqual(["gpt-6.2-astra", "gpt-6.3-astra", "future-model"]);
    expect(JSON.parse(await getCustomModelsJson()).providers["openai-codex"].models).toHaveLength(2);
  });

  test("Sign in with ChatGPT identifies this installation by one stable device ID", async () => {
    async function agentHostId(): Promise<string | null> {
      const abort = new AbortController();
      let authUrl: string | undefined;
      await expect(loginPiOAuthProvider("openai", {
        signal: abort.signal,
        notify: (event) => { if (event.type === "auth_url") authUrl = event.url; },
        // Reject the prompt so the provider reaches its cleanup before we start
        // another login. Aborting in notify races the prompt's abort listener.
        prompt: async () => { throw new Error("cancelled by test"); },
      })).rejects.toThrow("cancelled by test");
      return new URL(authUrl!).searchParams.get("ext_agent_host_id");
    }
    const first = await agentHostId();
    expect(first).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    expect(await agentHostId()).toBe(first);
  });
});
