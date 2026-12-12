import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, readFile, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { getAgentsInTheCloudRuntimeContext } from "@agents-in-the-cloud/core";
import { escapeHtml } from "@agents-in-the-cloud/shared";
import { formatSkillsForPrompt, loadSkills, stripFrontmatter, type Skill } from "@earendil-works/pi-coding-agent";

export const noxStackContainerLivePath = "/home/agents-in-the-cloud/.npstack/live";

export interface InstalledNoxStackLayout {
  liveDir: string;
  skillNames: string[];
  agentNames: string[];
  skillCount: number;
  agentCount: number;
}

interface InstalledSkill extends Skill {
  body: string;
  containerFilePath: string;
  containerBaseDir: string;
}

export function noxStackHomeDir(dataDir = getAgentsInTheCloudRuntimeContext().agentsInTheCloudDataDir): string {
  return join(dataDir, "home");
}

export function noxStackLiveDir(dataDir = getAgentsInTheCloudRuntimeContext().agentsInTheCloudDataDir): string {
  return join(noxStackHomeDir(dataDir), ".npstack", "live");
}

async function makeTreeWritable(root: string): Promise<void> {
  if (!existsSync(root)) return;
  const info = await lstat(root);
  if (info.isSymbolicLink()) return;
  if (info.isDirectory()) {
    await chmod(root, 0o755);
    const entries = await readdir(root);
    for (const entry of entries) {
      await makeTreeWritable(join(root, entry));
    }
    return;
  }
  await chmod(root, 0o644);
}

async function makeTreeReadOnly(root: string): Promise<void> {
  const info = await lstat(root);
  if (info.isSymbolicLink()) return;
  if (info.isDirectory()) {
    const entries = await readdir(root);
    for (const entry of entries) {
      await makeTreeReadOnly(join(root, entry));
    }
    await chmod(root, 0o555);
    return;
  }
  const executable = (info.mode & 0o111) !== 0;
  await chmod(root, executable ? 0o555 : 0o444);
}

async function extractTarball(tarball: Uint8Array, destination: string): Promise<void> {
  const child = Bun.spawn(["tar", "-xzf", "-", "--strip-components=1", "-C", destination], {
    stdin: tarball,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (exitCode !== 0) {
    throw new Error(`Could not extract skills archive: ${stderr.trim() || `tar exited with ${exitCode}`}`);
  }
}

async function discoverSkills(liveDir: string): Promise<string[]> {
  const skillsDir = join(liveDir, "skills");
  if (!existsSync(skillsDir)) {
    throw new Error("Downloaded skills repository does not contain a skills/ directory.");
  }
  const entries = await readdir(skillsDir, { withFileTypes: true });
  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (existsSync(join(skillsDir, entry.name, "SKILL.md"))) {
      names.push(entry.name);
    }
  }
  names.sort((left, right) => left.localeCompare(right));
  if (names.length === 0) {
    throw new Error("Downloaded skills repository contains no skills/*/SKILL.md files.");
  }
  return names;
}

async function discoverAgents(liveDir: string): Promise<string[]> {
  const agentsDir = join(liveDir, "agents");
  if (!existsSync(agentsDir)) return [];
  const entries = await readdir(agentsDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
}

async function syncManagedSymlinks(directory: string, targets: Map<string, string>, managedMarker: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const existing = await readdir(directory);
  for (const name of existing) {
    const full = join(directory, name);
    const info = await lstat(full);
    if (!info.isSymbolicLink()) continue;
    const linkTarget = await readlink(full);
    if (!linkTarget.includes(managedMarker)) continue;
    const expected = targets.get(name);
    if (expected === linkTarget) continue;
    await rm(full, { force: true });
  }
  for (const [name, target] of targets.entries()) {
    const full = join(directory, name);
    if (existsSync(full)) {
      const info = await lstat(full);
      if (info.isSymbolicLink()) {
        const current = await readlink(full);
        if (current === target) continue;
        if (!current.includes(managedMarker)) continue;
        await rm(full, { force: true });
      } else {
        continue;
      }
    }
    await symlink(target, full);
  }
}

async function syncPiModePromptShortcut(homeDir: string, skillNames: readonly string[]): Promise<void> {
  const promptsStore = join(homeDir, ".npstack", "prompts");
  const piPromptsDir = join(homeDir, ".pi", "agent", "prompts");
  const targets = new Map<string, string>();
  if (skillNames.includes("npmode")) {
    await mkdir(promptsStore, { recursive: true });
    const promptBody = `---\ndescription: Run the npstack npmode workflow\n---\nRead ${noxStackContainerLivePath}/skills/npmode/SKILL.md in full and follow it for the task below.\n\n$@\n`;
    await writeFile(join(promptsStore, "npmode.md"), promptBody, "utf8");
    targets.set("npmode.md", "../../../.npstack/prompts/npmode.md");
  }
  await syncManagedSymlinks(piPromptsDir, targets, ".npstack/prompts/");
}

export async function installNoxStackTarball(options: {
  tarball: Uint8Array;
  dataDir?: string;
}): Promise<InstalledNoxStackLayout> {
  const homeDir = noxStackHomeDir(options.dataDir);
  const stackRoot = join(homeDir, ".npstack");
  const liveDir = join(stackRoot, "live");
  const stagingDir = join(stackRoot, `.staging-${crypto.randomUUID()}`);
  const backupDir = join(stackRoot, `.previous-${crypto.randomUUID()}`);

  await mkdir(stagingDir, { recursive: true });
  try {
    await extractTarball(options.tarball, stagingDir);
    const skillNames = await discoverSkills(stagingDir);
    const agentNames = await discoverAgents(stagingDir);
    await makeTreeReadOnly(stagingDir);

    const hadPrevious = existsSync(liveDir);
    if (hadPrevious) {
      await rename(liveDir, backupDir);
    }
    try {
      await rename(stagingDir, liveDir);
    } catch (error) {
      if (hadPrevious && existsSync(backupDir) && !existsSync(liveDir)) {
        await rename(backupDir, liveDir);
      }
      throw error;
    }

    if (hadPrevious && existsSync(backupDir)) {
      await makeTreeWritable(backupDir);
      await rm(backupDir, { recursive: true, force: true });
    }

    const agentsSkillsLinks = new Map(skillNames.map((name) => [name, `../../.npstack/live/skills/${name}`]));
    const piSkillsLinks = new Map(skillNames.map((name) => [name, `../../../.npstack/live/skills/${name}`]));
    const claudeSkillsLinks = new Map(skillNames.map((name) => [name, `../../.npstack/live/skills/${name}`]));
    const claudeAgentsLinks = new Map(agentNames.map((name) => [name, `../../.npstack/live/agents/${name}`]));

    await Promise.all([
      syncManagedSymlinks(join(homeDir, ".agents", "skills"), agentsSkillsLinks, ".npstack/live/skills/"),
      syncManagedSymlinks(join(homeDir, ".pi", "agent", "skills"), piSkillsLinks, ".npstack/live/skills/"),
      syncManagedSymlinks(join(homeDir, ".claude", "skills"), claudeSkillsLinks, ".npstack/live/skills/"),
      syncManagedSymlinks(join(homeDir, ".claude", "agents"), claudeAgentsLinks, ".npstack/live/agents/"),
      syncPiModePromptShortcut(homeDir, skillNames),
    ]);

    return {
      liveDir,
      skillNames,
      agentNames,
      skillCount: skillNames.length,
      agentCount: agentNames.length,
    };
  } catch (error) {
    if (existsSync(stagingDir)) {
      await makeTreeWritable(stagingDir).catch(() => {});
      await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
    throw error;
  }
}

export async function loadInstalledSkills(dataDir?: string): Promise<InstalledSkill[]> {
  const liveDir = noxStackLiveDir(dataDir);
  const skillsDir = join(liveDir, "skills");
  if (!existsSync(skillsDir)) return [];
  const entries = await readdir(skillsDir, { withFileTypes: true });
  const paths: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillPath = join(skillsDir, entry.name, "SKILL.md");
    if (existsSync(skillPath)) paths.push(skillPath);
  }
  if (paths.length === 0) return [];
  paths.sort((left, right) => left.localeCompare(right));
  const loaded = loadSkills({
    cwd: liveDir,
    agentDir: join(liveDir, ".agent"),
    skillPaths: paths,
    includeDefaults: false,
  });
  const result: InstalledSkill[] = [];
  for (const skill of loaded.skills) {
    const raw = await readFile(skill.filePath, "utf8");
    const relative = skill.filePath.slice(liveDir.length).replaceAll("\\", "/");
    const containerFilePath = `${noxStackContainerLivePath}${relative}`;
    const containerBaseDir = posix.dirname(containerFilePath);
    result.push({
      ...skill,
      filePath: containerFilePath,
      baseDir: containerBaseDir,
      containerFilePath,
      containerBaseDir,
      body: stripFrontmatter(raw).trim(),
    });
  }
  return result;
}

export async function readInstalledHubStackPrompt(dataDir?: string): Promise<string | undefined> {
  const skills = await loadInstalledSkills(dataDir);
  if (skills.length === 0) return undefined;
  const formatted = formatSkillsForPrompt(skills).trim();
  return formatted || undefined;
}

export async function expandInstalledHubSkillCommand(text: string, dataDir?: string): Promise<string> {
  const trimmed = text.trim();
  const explicitMatch = trimmed.match(/^\/skill:(\S*)(?:\s+([\s\S]*))?$/);
  if (explicitMatch) {
    const name = explicitMatch[1] ?? "";
    const skills = await loadInstalledSkills(dataDir);
    const skill = skills.find((candidate) => candidate.name === name);
    if (!skill) throw new Error(`Unknown or invalid skill: ${name || "(missing name)"}`);
    const block = `<skill name="${escapeHtml(skill.name)}" location="${escapeHtml(skill.containerFilePath)}">\nReferences are relative to ${skill.containerBaseDir}.\n\n${skill.body}\n</skill>`;
    const args = explicitMatch[2]?.trim();
    return args ? `${block}\n\n${args}` : block;
  }
  const directMatch = trimmed.match(/^\/([a-zA-Z0-9][a-zA-Z0-9_-]*)(?:\s+([\s\S]*))?$/);
  if (!directMatch) return text;
  const name = directMatch[1]!;
  const skills = await loadInstalledSkills(dataDir);
  const skill = skills.find((candidate) => candidate.name === name);
  if (!skill) return text;
  const block = `<skill name="${escapeHtml(skill.name)}" location="${escapeHtml(skill.containerFilePath)}">\nReferences are relative to ${skill.containerBaseDir}.\n\n${skill.body}\n</skill>`;
  const args = directMatch[2]?.trim();
  return args ? `${block}\n\n${args}` : block;
}
