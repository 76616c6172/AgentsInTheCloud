import { agentsInTheCloudDataPath, getAgentsInTheCloudRuntimeContext, isNotFoundError } from "@agents-in-the-cloud/core";
import { errorMessage, type WorkspaceServerSocketHandler, type WorkspaceSocketConnection } from "@agents-in-the-cloud/shared";
import { stat } from "node:fs/promises";
import { workspaceWorkHostPath } from "@agents-in-the-cloud/workspace";
import { cachedWorkspaceTemplateSourcePath } from "@agents-in-the-cloud/workspace-templates";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { readDictationModel, dictationModel } from "./models.ts";
import { captureProcessStderr, processExitMessage } from "./process-diagnostics.ts";
import { addTranscriptionContext, readDictationContext } from "./dictation-context.ts";
import { ensureTranscriptionRuntime } from "./runtime.ts";
import { ensureCohereRuntime } from "./cohere-runtime.ts";
import { spawnTranscriptionProcess } from "./process.ts";

const transcriptionPort = 8098;
const transcriptionReadyUrl = `http://127.0.0.1:${transcriptionPort}/ready`;
const transcriptionSocketUrl = `ws://127.0.0.1:${transcriptionPort}/v1/realtime`;
let transcriptionServer: Promise<void> | undefined;
let transcriptionProcess: ReturnType<typeof Bun.spawn> | undefined;
let modelGeneration = 0;

async function isTranscriptionServerReady(): Promise<boolean> {
  try {
    return (await fetch(transcriptionReadyUrl)).ok;
  } catch {
    return false;
  }
}

function transcriptionCacheDir(): string {
  return agentsInTheCloudDataPath(getAgentsInTheCloudRuntimeContext(), "transcription-cache");
}

type DictationModel = ReturnType<typeof dictationModel>;

function artifactPath({ runtime, artifact }: DictationModel): string {
  return join(transcriptionCacheDir(), runtime, "models", artifact.repository, artifact.revision, artifact.filename);
}

async function artifactProgress(model: DictationModel): Promise<number> {
  const { artifact } = model;
  const path = artifactPath(model);
  const size = await stat(path).then((file) => file.size).catch(async (error) => {
    if (!isNotFoundError(error)) throw error;
    return await stat(`${path}.partial`).then((file) => file.size).catch((partialError) => {
      if (isNotFoundError(partialError)) return 0;
      throw partialError;
    });
  });
  return Math.min(100, Math.floor(size / artifact.size * 100));
}

async function startTranscriptionServer(model: DictationModel, executable: string): Promise<void> {
  const command = model.runtime === "cohere" ? [
    executable, "-I", join(import.meta.dir, "cohere.py"),
    "--port", String(transcriptionPort),
    "--model", artifactPath(model),
    "--url", `https://huggingface.co/${model.artifact.repository}/resolve/${model.artifact.revision}/${model.artifact.filename}`,
    "--sha256", model.artifact.sha256,
    ...(model.id === "cohere-2-full-fast" ? ["--full"] : []),
  ] : [
    executable,
    "serve",
    "--host", "127.0.0.1",
    "--port", String(transcriptionPort),
    "--threads", String(Math.max(2, Math.min(8, availableParallelism()))),
    "--asr-model", model.id,
    "--device", "cpu",
    "--no-ui",
  ];
  const child = spawnTranscriptionProcess(command, transcriptionCacheDir());
  transcriptionProcess = child;
  void child.exited.then(() => {
    if (transcriptionProcess !== child) return;
    transcriptionServer = undefined;
    transcriptionProcess = undefined;
  });
  const stderr = captureProcessStderr(child.stderr);

  for (let attempt = 0; attempt < 1_200; attempt += 1) {
    if (child.exitCode !== null) throw new Error(processExitMessage(model.name, child.exitCode, await stderr));
    if (child !== transcriptionProcess) throw new Error("The dictation model changed");
    if (await isTranscriptionServerReady()) return;
    await Bun.sleep(500);
  }
  child.kill();
  throw new Error(`${model.name} did not become ready within ten minutes`);
}

export async function stopTranscriptionServer(): Promise<void> {
  modelGeneration++;
  const process = transcriptionProcess;
  transcriptionProcess = undefined;
  transcriptionServer = undefined;
  if (!process || process.exitCode !== null) return;
  process.kill();
  await process.exited;
}

function ensureTranscriptionServer(model: DictationModel, executable: string): Promise<void> {
  if (transcriptionServer) return transcriptionServer;
  const pending = startTranscriptionServer(model, executable).catch((error) => {
    if (transcriptionServer === pending) transcriptionServer = undefined;
    throw error;
  });
  transcriptionServer = pending;
  return pending;
}

function status(socket: WorkspaceSocketConnection, state: "loading" | "error", message: string, progress?: number): void {
  socket.send(JSON.stringify({ type: "agents-in-the-cloud.dictation.status", status: state, message, progress }));
}

export const createDictationSocketSession: WorkspaceServerSocketHandler = (url) => {
  if (url.pathname !== "/dictation/realtime") return undefined;

  let browser: WorkspaceSocketConnection | undefined;
  let upstream: WebSocket | undefined;
  let phrases: string[] = [];

  async function connect(): Promise<void> {
    let progressTimer: ReturnType<typeof setInterval> | undefined;
    try {
      const generation = modelGeneration;
      const model = dictationModel(await readDictationModel());
      if (model.runtime === "nemo-speech") {
        const workspaceId = url.searchParams.get("workspaceId");
        const workspaceTemplateId = url.searchParams.get("workspaceTemplateId");
        const source = workspaceId ? workspaceWorkHostPath(workspaceId)
          : workspaceTemplateId ? await cachedWorkspaceTemplateSourcePath(workspaceTemplateId) : undefined;
        phrases = source ? await readDictationContext(source) : [];
      }
      let reportedProgress = -1;
      const reportProgress = async () => {
        if (!browser) return;
        const progress = await artifactProgress(model);
        if (progress === reportedProgress) return;
        reportedProgress = progress;
        const message = progress < 100 ? `Downloading ${model.name} · ${progress}%` : `Loading ${model.name}…`;
        status(browser, "loading", message, progress);
      };
      if (browser) status(browser, "loading", "Preparing the CPU dictation runtime…", 0);
      const executable = model.runtime === "cohere"
        ? await ensureCohereRuntime(transcriptionCacheDir())
        : await ensureTranscriptionRuntime(transcriptionCacheDir());
      if (!browser) return;
      await reportProgress();
      if (generation !== modelGeneration) throw new Error("The dictation model changed");
      progressTimer = setInterval(() => void reportProgress(), 250);
      await ensureTranscriptionServer(model, executable);
      if (!browser) return;
      upstream = new WebSocket(transcriptionSocketUrl);
      upstream.addEventListener("message", (event) => browser?.send(String(event.data)));
      upstream.addEventListener("error", () => {
        if (browser) status(browser, "error", "The dictation service disconnected");
      });
      upstream.addEventListener("close", () => browser?.close());
    } catch (error) {
      if (!browser) return;
      status(browser, "error", errorMessage(error));
      browser.close(1011, "dictation service unavailable");
    } finally {
      if (progressTimer) clearInterval(progressTimer);
    }
  }

  return {
    open(socket) {
      browser = socket;
      status(socket, "loading", "Preparing the CPU dictation model…", 0);
      void connect();
    },
    message(_socket, message) {
      if (upstream?.readyState !== WebSocket.OPEN) throw new Error("Audio arrived before the transcription server was ready");
      upstream.send(message instanceof Uint8Array ? new Uint8Array(message).buffer : addTranscriptionContext(message, phrases));
    },
    close() {
      upstream?.close();
      browser = undefined;
    },
  };
};
