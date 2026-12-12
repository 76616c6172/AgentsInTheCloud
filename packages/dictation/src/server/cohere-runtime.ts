import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";

const requirements = join(import.meta.dir, "../../requirements.txt");
const bundled = "/opt/cohere-transcribe/bin/python";
let installation: Promise<string> | undefined;

export function ensureCohereRuntime(cacheDir: string): Promise<string> {
  installation ??= installRuntime(cacheDir).catch((error) => {
    installation = undefined;
    throw error;
  });
  return installation;
}

async function installRuntime(cacheDir: string): Promise<string> {
  if (await Bun.file(bundled).exists()) return bundled;
  const hash = createHash("sha256").update(await Bun.file(requirements).text()).digest("hex");
  const directory = join(cacheDir, "runtimes", `cohere-${hash}`);
  const python = join(directory, "bin", "python");
  if (await Bun.file(python).exists()) return python;

  await mkdir(join(cacheDir, "runtimes"), { recursive: true });
  const temporary = await mkdtemp(`${directory}.partial-`);
  try {
    await run(["python3", "-m", "venv", temporary]);
    await run([join(temporary, "bin", "python"), "-m", "pip", "install", "--only-binary=:all:", "-r", requirements]);
    await rename(temporary, directory);
    return python;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function run(command: string[]): Promise<void> {
  const child = Bun.spawn(command, { stdout: "inherit", stderr: "pipe" });
  const stderr = await new Response(child.stderr).text();
  if (await child.exited !== 0) throw new Error(`Could not install Cohere Transcribe: ${stderr.trim()}`);
}
