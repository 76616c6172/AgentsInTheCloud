import { agentsInTheCloudDataPath, getAgentsInTheCloudRuntimeContext } from "@agents-in-the-cloud/core";
import { readJsonSettings, updateJsonSettings } from "@agents-in-the-cloud/core/json-settings";
import { Type } from "typebox";
import { Value } from "typebox/value";

export const dictationModels = [
  {
    id: "cohere-2-fast", runtime: "cohere", name: "Cohere Transcribe 2 Nano · Fast", description: "Quick dictation on release",
    artifact: {
      repository: "handy-computer/cohere-transcribe-2.0-nano-gguf", revision: "e964315c3683c5c767418452ccce0819f455ac11",
      filename: "cohere-transcribe-2.0-nano-Q4_K_M.gguf", size: 334728224, sha256: "96685bb54510d43e6cd7c729d02931a232466721cc4de3cec5d5d4f3438bcf81",
    },
  },
  {
    id: "cohere-2-full-fast", runtime: "cohere", name: "Cohere Transcribe 2 · Fast", description: "Full 2B model, processes speech as you talk",
    artifact: {
      repository: "handy-computer/cohere-transcribe-2.0-gguf", revision: "c5ee570b152bafdede71a08da15a10526d889209",
      filename: "cohere-transcribe-2.0-Q4_K_M.gguf", size: 1404711296, sha256: "27ce7f9d9a69bf00353e8d69a17a4a79f070fad993a3e836ab76514589da8890",
    },
  },
  {
    id: "nemotron-3.5", runtime: "nemo-speech", name: "Nemotron 3.5", description: "Multilingual streaming dictation",
    artifact: { repository: "nvidia/nemotron-3.5-asr-streaming-0.6b", revision: "1c8deaecc64b91f034d73e08dd8b64625eb3395d", filename: "nemotron-3.5-asr-streaming-0.6b.q8_0.gguf", size: 741548352 },
  },
  {
    id: "nemotron-en", runtime: "nemo-speech", name: "Nemotron English", description: "English streaming dictation",
    artifact: { repository: "nvidia/nemotron-speech-streaming-en-0.6b", revision: "ebe59e5a817142986528bbbee5dba8db7b38ed50", filename: "nemotron-speech-streaming-en-0.6b.q8_0.gguf", size: 699872960 },
  },
] as const;

export type DictationModelId = (typeof dictationModels)[number]["id"];
export const defaultDictationModel: DictationModelId = "cohere-2-fast";

const settingsSchema = Type.Object({
  model: Type.Optional(Type.Union([
    ...dictationModels.map(({ id }) => Type.Literal(id)),
    Type.Literal("parakeet-tdt"),
    Type.Literal("parakeet-ctc"),
  ])),
});

function settingsPath(): string {
  return agentsInTheCloudDataPath(getAgentsInTheCloudRuntimeContext(), "transcription.json");
}

export function isDictationModelId(value: string): value is DictationModelId {
  return dictationModels.some((model) => model.id === value);
}

export function dictationModel(id: DictationModelId): (typeof dictationModels)[number] {
  const model = dictationModels.find((candidate) => candidate.id === id);
  if (!model) throw new Error(`unsupported dictation model: ${id}`);
  return model;
}

export async function readDictationModel(): Promise<DictationModelId> {
  const { model } = Value.Parse(settingsSchema, await readJsonSettings(settingsPath()));
  return model && isDictationModelId(model) ? model : defaultDictationModel;
}

export async function writeDictationModel(model: DictationModelId): Promise<void> {
  await updateJsonSettings(settingsPath(), (settings) => {
    settings.model = model;
  });
}
