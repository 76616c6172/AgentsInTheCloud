import { gitHubProvider } from "@agents-in-the-cloud/github";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

const gitHubCommitSchema = Type.Object({
  sha: Type.String({ minLength: 7 }),
  html_url: Type.String(),
  commit: Type.Object({
    message: Type.String(),
    committer: Type.Optional(Type.Object({ date: Type.Optional(Type.String()) })),
    author: Type.Optional(Type.Object({ date: Type.Optional(Type.String()) })),
  }),
});

const gitHubCompareSchema = Type.Object({
  html_url: Type.String(),
  commits: Type.Array(gitHubCommitSchema),
});

type GitHubCommitPayload = Static<typeof gitHubCommitSchema>;

export interface RemoteSkillCommit {
  sha: string;
  message: string;
  date: string;
  htmlUrl: string;
}

export interface SkillCommitComparison {
  commits: RemoteSkillCommit[];
  compareUrl: string;
}

function firstLine(message: string): string {
  return message.split(/\r?\n/, 1)[0]?.trim() || message.trim();
}

function toRemoteCommit(payload: GitHubCommitPayload): RemoteSkillCommit {
  return {
    sha: payload.sha,
    message: firstLine(payload.commit.message),
    date: payload.commit.committer?.date ?? payload.commit.author?.date ?? "",
    htmlUrl: payload.html_url,
  };
}

function gitHubHeaders(token?: string): Headers {
  const headers = new Headers({
    Accept: "application/vnd.github+json",
    "User-Agent": "agents-in-the-cloud-nox-stack",
  });
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return headers;
}

export function readConfiguredGitHubToken(): string | undefined {
  return gitHubProvider.credential()?.token;
}

async function fetchGitHubJson(url: string, token?: string): Promise<string> {
  const response = await fetch(url, { headers: gitHubHeaders(token) });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const hint = response.status === 404 && !token ? " Connect GitHub in Settings if this repository is private." : "";
    throw new Error(`GitHub request failed (${response.status}): ${body.slice(0, 160) || response.statusText}.${hint}`);
  }
  return await response.text();
}

export async function fetchLatestSkillCommit(owner: string, repo: string, branch: string, token = readConfiguredGitHubToken()): Promise<RemoteSkillCommit> {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(branch)}`;
  const raw = await fetchGitHubJson(url, token);
  const parsed = Value.Parse(gitHubCommitSchema, JSON.parse(raw));
  return toRemoteCommit(parsed);
}

export async function fetchSkillCommitComparison(
  owner: string,
  repo: string,
  baseSha: string,
  headSha: string,
  token = readConfiguredGitHubToken(),
): Promise<SkillCommitComparison> {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(baseSha)}...${encodeURIComponent(headSha)}`;
  const raw = await fetchGitHubJson(url, token);
  const parsed = Value.Parse(gitHubCompareSchema, JSON.parse(raw));
  return {
    commits: parsed.commits.map(toRemoteCommit).reverse(),
    compareUrl: parsed.html_url,
  };
}

export async function downloadSkillTarball(owner: string, repo: string, sha: string, token = readConfiguredGitHubToken()): Promise<Uint8Array> {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tarball/${encodeURIComponent(sha)}`;
  const response = await fetch(url, { headers: gitHubHeaders(token), redirect: "follow" });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Could not download skills archive (${response.status}): ${body.slice(0, 160) || response.statusText}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}
