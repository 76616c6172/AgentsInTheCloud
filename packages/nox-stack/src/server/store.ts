import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getAgentsInTheCloudRuntimeContext, writeJsonAtomic } from "@agents-in-the-cloud/core";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

export const defaultNoxStackRepositoryUrl = "https://github.com/76616c6172/npstack";
export const defaultNoxStackBranch = "main";

const installedRecordSchema = Type.Object({
  sha: Type.String({ minLength: 7 }),
  message: Type.String(),
  date: Type.String(),
  htmlUrl: Type.String(),
  installedAt: Type.Number(),
  skillCount: Type.Integer({ minimum: 0 }),
  agentCount: Type.Integer({ minimum: 0 }),
});

const noxStackStoreSchema = Type.Object({
  version: Type.Literal(1),
  repositoryUrl: Type.String({ minLength: 1 }),
  branch: Type.String({ minLength: 1 }),
  installed: Type.Optional(installedRecordSchema),
});

export type InstalledNoxStackRecord = Static<typeof installedRecordSchema>;
export type NoxStackStoreState = Static<typeof noxStackStoreSchema>;

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  url: string;
}

export function parseGitHubRepositoryUrl(raw: string): ParsedGitHubRepo {
  const trimmed = raw.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
  const shorthand = trimmed.match(/^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)$/);
  if (shorthand) {
    const owner = shorthand[1]!;
    const repo = shorthand[2]!;
    return { owner, repo, url: `https://github.com/${owner}/${repo}` };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Enter a valid GitHub repository URL (for example https://github.com/owner/repo).");
  }
  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "github.com") {
    throw new Error("Only https://github.com/<owner>/<repo> repositories are supported.");
  }
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length !== 2) {
    throw new Error("GitHub repository URL must include both owner and repository name.");
  }
  const owner = parts[0]!;
  const repo = parts[1]!;
  if (!/^[a-zA-Z0-9_.-]+$/.test(owner) || !/^[a-zA-Z0-9_.-]+$/.test(repo)) {
    throw new Error("GitHub repository owner or name contains unsupported characters.");
  }
  return { owner, repo, url: `https://github.com/${owner}/${repo}` };
}

export function normalizeNoxStackBranch(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || !/^[a-zA-Z0-9._/-]+$/.test(trimmed) || trimmed.includes("..")) {
    throw new Error("Enter a valid branch name (for example main).");
  }
  return trimmed;
}

export function noxStackStorePath(dataDir = getAgentsInTheCloudRuntimeContext().agentsInTheCloudDataDir): string {
  return join(dataDir, "npstack.json");
}

export function defaultNoxStackState(): NoxStackStoreState {
  return {
    version: 1,
    repositoryUrl: defaultNoxStackRepositoryUrl,
    branch: defaultNoxStackBranch,
  };
}

export async function readNoxStackStore(dataDir?: string): Promise<NoxStackStoreState> {
  try {
    const raw = await readFile(noxStackStorePath(dataDir), "utf8");
    return Value.Parse(noxStackStoreSchema, JSON.parse(raw));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return defaultNoxStackState();
    }
    throw error;
  }
}

export async function writeNoxStackStore(state: NoxStackStoreState, dataDir?: string): Promise<void> {
  const path = noxStackStorePath(dataDir);
  await mkdir(dirname(path), { recursive: true });
  await writeJsonAtomic(path, Value.Parse(noxStackStoreSchema, state));
}
