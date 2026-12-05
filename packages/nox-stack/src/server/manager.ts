import { errorMessage, type WorkspaceServerModuleContext } from "@agents-in-the-cloud/shared";
import { onGitHostingCredentialsChanged } from "@agents-in-the-cloud/git-hosting";
import {
  downloadSkillTarball,
  fetchLatestSkillCommit,
  fetchSkillCommitComparison,
  type RemoteSkillCommit,
  type SkillCommitComparison,
} from "./github.ts";
import { installNoxStackTarball } from "./install.ts";
import {
  defaultNoxStackBranch,
  defaultNoxStackRepositoryUrl,
  normalizeNoxStackBranch,
  parseGitHubRepositoryUrl,
  readNoxStackStore,
  writeNoxStackStore,
  type InstalledNoxStackRecord,
  type NoxStackStoreState,
} from "./store.ts";

const pollIntervalMs = 5 * 60 * 1000;

export type NoxStackUpdateState = "idle" | "checking" | "available" | "downloading" | "failed";

export interface NoxStackSnapshot {
  state: NoxStackUpdateState;
  repositoryUrl: string;
  branch: string;
  installed?: InstalledNoxStackRecord;
  target?: RemoteSkillCommit;
  error?: string;
}

export interface NoxStackManagerDeps {
  dataDir?: string;
  readStore?: () => Promise<NoxStackStoreState>;
  writeStore?: (state: NoxStackStoreState) => Promise<void>;
  fetchLatestCommit?: (owner: string, repo: string, branch: string) => Promise<RemoteSkillCommit>;
  fetchComparison?: (owner: string, repo: string, baseSha: string, headSha: string) => Promise<SkillCommitComparison>;
  downloadTarball?: (owner: string, repo: string, sha: string) => Promise<Uint8Array>;
  installTarball?: (options: { tarball: Uint8Array; dataDir?: string }) => Promise<{ skillCount: number; agentCount: number }>;
  setInterval?: (handler: () => void, interval: number) => void;
  onRender?: (snapshot: NoxStackSnapshot, options: { checked?: boolean; updated?: boolean }) => void;
}

export class NoxStackConflictError extends Error {}

export class NoxStackUpdateManager {
  private context: WorkspaceServerModuleContext | undefined;
  private store: NoxStackStoreState | undefined;
  private state: NoxStackUpdateState = "idle";
  private target: RemoteSkillCommit | undefined;
  private error: string | undefined;
  private downloadPromise: Promise<void> | undefined;
  private configGeneration = 0;

  constructor(private readonly deps: NoxStackManagerDeps = {}) {}

  private readStore(): Promise<NoxStackStoreState> {
    return (this.deps.readStore ?? (() => readNoxStackStore(this.deps.dataDir)))();
  }

  private writeStore(state: NoxStackStoreState): Promise<void> {
    return (this.deps.writeStore ?? ((next) => writeNoxStackStore(next, this.deps.dataDir)))(state);
  }

  async initialize(context: WorkspaceServerModuleContext): Promise<void> {
    this.context = context;
    this.store = await this.readStore();
    this.notify();
    await this.checkNow().catch((error) => console.error("Nox Stack update check failed", error));
    onGitHostingCredentialsChanged(() => {
      void this.checkNow().catch((error) => console.error("Nox Stack update check failed after credential change", error));
    });
    const poll = () => void this.checkNow().catch((error) => console.error("Nox Stack update check failed", error));
    if (this.deps.setInterval) {
      this.deps.setInterval(poll, pollIntervalMs);
    } else {
      const timer = setInterval(poll, pollIntervalMs);
      timer.unref?.();
    }
  }

  snapshot(): NoxStackSnapshot {
    const store = this.store ?? { version: 1, repositoryUrl: defaultNoxStackRepositoryUrl, branch: defaultNoxStackBranch };
    return {
      state: this.state,
      repositoryUrl: store.repositoryUrl,
      branch: store.branch,
      installed: store.installed,
      target: this.target,
      error: this.error,
    };
  }

  private notify(options: { checked?: boolean; updated?: boolean } = {}): void {
    this.deps.onRender?.(this.snapshot(), options);
  }

  private setState(state: NoxStackUpdateState, options: { error?: string; checked?: boolean; updated?: boolean } = {}): void {
    this.state = state;
    this.error = options.error;
    this.notify({ checked: options.checked, updated: options.updated });
  }

  async checkNow(options: { announceCurrent?: boolean } = {}): Promise<void> {
    if (this.downloadPromise) return;
    const store = this.store ?? await this.readStore();
    this.store = store;
    const generation = this.configGeneration;
    if (this.state === "idle" || this.state === "failed") {
      this.setState("checking");
    }
    let target: RemoteSkillCommit;
    try {
      const repo = parseGitHubRepositoryUrl(store.repositoryUrl);
      target = await (this.deps.fetchLatestCommit ?? fetchLatestSkillCommit)(repo.owner, repo.repo, store.branch);
    } catch (error) {
      if (generation !== this.configGeneration || this.downloadPromise) return;
      this.setState("failed", { error: errorMessage(error) });
      throw error;
    }
    if (generation !== this.configGeneration || this.downloadPromise) return;
    this.target = target;
    const updateAvailable = !store.installed || store.installed.sha !== target.sha;
    if (updateAvailable) {
      this.setState("available");
    } else {
      this.setState("idle", { checked: options.announceCurrent ?? false });
    }
  }

  startDownload(): Promise<void> {
    if (this.downloadPromise) return this.downloadPromise;
    if (!this.target || (this.state !== "available" && this.state !== "failed")) {
      throw new NoxStackConflictError("No skills update is available to download. Check for updates first.");
    }
    const target = this.target;
    const store = this.store;
    if (!store) {
      throw new NoxStackConflictError("Skills settings are not initialized yet.");
    }
    this.downloadPromise = this.performDownload(store, target).catch((error) => {
      this.setState("failed", { error: errorMessage(error) });
    }).finally(() => {
      this.downloadPromise = undefined;
    });
    return this.downloadPromise;
  }

  private async performDownload(store: NoxStackStoreState, target: RemoteSkillCommit): Promise<void> {
    const repo = parseGitHubRepositoryUrl(store.repositoryUrl);
    this.setState("downloading");
    const tarball = await (this.deps.downloadTarball ?? downloadSkillTarball)(repo.owner, repo.repo, target.sha);
    const installed = await (this.deps.installTarball ?? installNoxStackTarball)({
      tarball,
      dataDir: this.deps.dataDir,
    });
    const nextStore: NoxStackStoreState = {
      ...store,
      installed: {
        sha: target.sha,
        message: target.message,
        date: target.date,
        htmlUrl: target.htmlUrl,
        installedAt: Date.now(),
        skillCount: installed.skillCount,
        agentCount: installed.agentCount,
      },
    };
    await this.writeStore(nextStore);
    this.store = nextStore;
    this.setState("idle", { updated: true });
  }

  async updateRepository(repositoryUrl: string, branch: string): Promise<void> {
    if (this.downloadPromise) {
      throw new NoxStackConflictError("Cannot change the skills repository while an update is downloading.");
    }
    const parsed = parseGitHubRepositoryUrl(repositoryUrl);
    const normalizedBranch = normalizeNoxStackBranch(branch);
    const current = this.store ?? await this.readStore();
    const changed = current.repositoryUrl !== parsed.url || current.branch !== normalizedBranch;
    const nextStore: NoxStackStoreState = {
      version: 1,
      repositoryUrl: parsed.url,
      branch: normalizedBranch,
      installed: changed ? undefined : current.installed,
    };
    await this.writeStore(nextStore);
    this.store = nextStore;
    this.configGeneration += 1;
    this.target = undefined;
    this.setState("idle");
    await this.checkNow({ announceCurrent: true });
  }

  async changeHistory(): Promise<SkillCommitComparison> {
    const store = this.store ?? await this.readStore();
    if (!this.target) {
      throw new Error("No pending skills update is available to inspect.");
    }
    const repo = parseGitHubRepositoryUrl(store.repositoryUrl);
    if (!store.installed) {
      return {
        commits: [this.target],
        compareUrl: `${repo.url}/commits/${encodeURIComponent(store.branch)}`,
      };
    }
    return await (this.deps.fetchComparison ?? fetchSkillCommitComparison)(repo.owner, repo.repo, store.installed.sha, this.target.sha);
  }

  clearError(): void {
    this.error = undefined;
    if (this.state === "failed") {
      this.state = this.target && (!this.store?.installed || this.store.installed.sha !== this.target.sha) ? "available" : "idle";
    }
    this.notify();
  }

  get moduleContext(): WorkspaceServerModuleContext | undefined {
    return this.context;
  }
}
