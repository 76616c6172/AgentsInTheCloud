import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createNoxStackRouteHandler,
  expandInstalledHubSkillCommand,
  installNoxStackTarball,
  NoxStackUpdateManager,
  parseGitHubRepositoryUrl,
  readInstalledHubStackPrompt,
  readNoxStackStore,
  type NoxStackSnapshot,
} from "../../src/server/index.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "npstack-test-"));
  tempDirs.push(dir);
  return dir;
}

async function makeTarball(files: Record<string, string>): Promise<Uint8Array> {
  const stage = await makeTempDir();
  const root = join(stage, "repo-abc1234");
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  const child = Bun.spawn(["tar", "-czf", "-", "-C", stage, "repo-abc1234"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(stderr || "tar failed");
  return new Uint8Array(stdout);
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    const live = join(dir, "home", ".npstack", "live");
    if (existsSync(live)) {
      await Bun.spawn(["chmod", "-R", "u+w", live]).exited;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

describe("npstack", () => {
  test("parses GitHub URLs and shorthand while rejecting non-GitHub hosts", () => {
    expect(parseGitHubRepositoryUrl("https://github.com/76616c6172/npstack.git")).toEqual({
      owner: "76616c6172",
      repo: "npstack",
      url: "https://github.com/76616c6172/npstack",
    });
    expect(parseGitHubRepositoryUrl("76616c6172/npstack")).toEqual({
      owner: "76616c6172",
      repo: "npstack",
      url: "https://github.com/76616c6172/npstack",
    });
    expect(() => parseGitHubRepositoryUrl("https://example.com/owner/repo")).toThrow();
  });

  test("installs tarball read-only, updates symlinks, respects disable-model-invocation, and expands /npmode and /skill:npmode", async () => {
    const dataDir = await makeTempDir();
    const customSkillDir = join(dataDir, "home", ".agents", "skills", "my-custom-skill");
    await mkdir(customSkillDir, { recursive: true });
    await writeFile(join(customSkillDir, "SKILL.md"), "---\nname: my-custom-skill\ndescription: Custom\n---\nKeep me.\n", "utf8");

    const v1 = await makeTarball({
      "agents/np-agent.md": "---\nname: np-agent\ndescription: Delegate\n---\nAgent body.\n",
      "skills/npmode/SKILL.md": "---\nname: npmode\ndescription: Router\ndisable-model-invocation: true\n---\n# npmode\nRule one.\n",
      "skills/npmode/worker.md": "Read this first.\n",
      "skills/how/SKILL.md": "---\nname: how\ndescription: Explain\ndisable-model-invocation: true\n---\n# How\n",
      "skills/old-skill/SKILL.md": "---\nname: old-skill\ndescription: Old\ndisable-model-invocation: true\n---\n# Old\n",
    });

    const first = await installNoxStackTarball({ tarball: v1, dataDir });
    expect(first.skillNames).toEqual(["how", "npmode", "old-skill"]);
    expect(first.agentNames).toEqual(["np-agent.md"]);

    const liveSkillPath = join(dataDir, "home", ".npstack", "live", "skills", "npmode", "SKILL.md");
    expect((await stat(liveSkillPath)).mode & 0o222).toBe(0);

    expect(await readlink(join(dataDir, "home", ".agents", "skills", "npmode"))).toBe("../../.npstack/live/skills/npmode");
    expect(await readlink(join(dataDir, "home", ".pi", "agent", "skills", "npmode"))).toBe("../../../.npstack/live/skills/npmode");
    expect(await readlink(join(dataDir, "home", ".pi", "agent", "prompts", "npmode.md"))).toBe("../../../.npstack/prompts/npmode.md");
    expect(await readlink(join(dataDir, "home", ".claude", "skills", "npmode"))).toBe("../../.npstack/live/skills/npmode");
    expect(await readlink(join(dataDir, "home", ".claude", "agents", "np-agent.md"))).toBe("../../.npstack/live/agents/np-agent.md");
    expect(existsSync(join(customSkillDir, "SKILL.md"))).toBe(true);

    expect(await readInstalledHubStackPrompt(dataDir)).toBeUndefined();

    const directExpanded = await expandInstalledHubSkillCommand("/npmode fix auth retry", dataDir);
    expect(directExpanded).toContain('<skill name="npmode" location="/home/agents-in-the-cloud/.npstack/live/skills/npmode/SKILL.md">');
    expect(directExpanded).toContain("Rule one.");
    expect(directExpanded).toEndWith("\n\nfix auth retry");

    const explicitExpanded = await expandInstalledHubSkillCommand("/skill:npmode fix auth retry", dataDir);
    expect(explicitExpanded).toBe(directExpanded);

    expect(await expandInstalledHubSkillCommand("/unknown-cmd hello", dataDir)).toBe("/unknown-cmd hello");
    expect(await expandInstalledHubSkillCommand("plain message", dataDir)).toBe("plain message");
    await expect(expandInstalledHubSkillCommand("/skill:missing", dataDir)).rejects.toThrow("Unknown or invalid skill: missing");

    const v2 = await makeTarball({
      "agents/np-agent.md": "---\nname: np-agent\ndescription: Delegate\n---\nAgent v2.\n",
      "skills/npmode/SKILL.md": "---\nname: npmode\ndescription: Router\ndisable-model-invocation: true\n---\n# npmode\nRule two.\n",
      "skills/auto-skill/SKILL.md": "---\nname: auto-skill\ndescription: Visible to model\n---\n# Auto\n",
    });

    const second = await installNoxStackTarball({ tarball: v2, dataDir });
    expect(second.skillNames).toEqual(["auto-skill", "npmode"]);
    expect(existsSync(join(dataDir, "home", ".agents", "skills", "old-skill"))).toBe(false);
    expect(existsSync(join(customSkillDir, "SKILL.md"))).toBe(true);
    expect((await lstat(join(dataDir, "home", ".agents", "skills", "npmode"))).isSymbolicLink()).toBe(true);
    expect(await readFile(liveSkillPath, "utf8")).toContain("Rule two.");

    const hubPrompt = await readInstalledHubStackPrompt(dataDir);
    expect(hubPrompt).toContain("<name>auto-skill</name>");
    expect(hubPrompt).toContain("/home/agents-in-the-cloud/.npstack/live/skills/auto-skill/SKILL.md");
    expect(hubPrompt).not.toContain("npmode");
  });

  test("checking for updates notifies without downloading until user triggers download", async () => {
    const dataDir = await makeTempDir();
    let downloadCalls = 0;
    const snapshots: NoxStackSnapshot[] = [];
    const tarball = await makeTarball({
      "skills/npmode/SKILL.md": "---\nname: npmode\ndescription: Router\ndisable-model-invocation: true\n---\n# npmode\n",
    });

    const manager = new NoxStackUpdateManager({
      dataDir,
      fetchLatestCommit: async () => ({
        sha: "1111111222222233333334444444555555566666",
        message: "Initial npstack",
        date: "2026-12-05T06:00:00Z",
        htmlUrl: "https://github.com/76616c6172/npstack/commit/1111111222222233333334444444555555566666",
      }),
      downloadTarball: async () => {
        downloadCalls += 1;
        return tarball;
      },
      onRender: (snapshot) => {
        snapshots.push(snapshot);
      },
    });

    await manager.checkNow();
    expect(manager.snapshot().state).toBe("available");
    expect(downloadCalls).toBe(0);
    expect((await readNoxStackStore(dataDir)).installed).toBeUndefined();

    await manager.startDownload();
    expect(downloadCalls).toBe(1);
    expect(manager.snapshot().state).toBe("idle");
    expect(manager.snapshot().installed?.sha).toBe("1111111222222233333334444444555555566666");
    expect(manager.snapshot().installed?.skillCount).toBe(1);
    expect(snapshots.some((item) => item.state === "available")).toBe(true);
    expect(snapshots.some((item) => item.state === "downloading")).toBe(true);

    const handle = createNoxStackRouteHandler(manager);
    const statusRes = await handle(new Request("http://localhost/nox-stack/status"), new URL("http://localhost/nox-stack/status"));
    expect(statusRes?.status).toBe(200);
    const statusBody = await statusRes!.json();
    expect(statusBody.installed.sha).toBe("1111111222222233333334444444555555566666");

    await chmod(join(dataDir, "home", ".npstack", "live"), 0o755);
  });
});
