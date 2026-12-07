import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, readdir, rename, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyAttachmentIntoWorkspace } from "../../prompt/src/server/attachment-drafts.ts";
import { buildGoProgram, commandSignal, withCommandSignal } from "@agents-in-the-cloud/core";
import { closeWorkspaceHelper, openWorkspaceFile, runWorkspaceProcess, statWorkspaceFiles, WorkspaceHelperError, WorkspaceHelperStatus } from "../src/index.ts";

let directory: string;
let socket: string;
let helper: Bun.Subprocess<"ignore", "inherit", "pipe">;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "helper-files-"));
  const binary = join(directory, "aitc-workspace-helper");
  await buildGoProgram(fileURLToPath(new URL("../helper", import.meta.url)), binary, `linux/${process.arch === "arm64" ? "arm64" : "amd64"}`);
  socket = join(directory, "helper.sock");
  helper = Bun.spawn(["sudo", "-n", binary, "--listen", socket, "--state", join(directory, "state")], { stdout: "inherit", stderr: "pipe" });
  const stderr = helper.stderr.pipeThrough(new TextDecoderStream()).getReader();
  let log = "";
  while (!log.includes("listening on")) {
    const { done, value } = await stderr.read();
    if (done) throw new Error(`The helper did not start: ${log}`);
    log += value;
  }
  void (async () => { while (!(await stderr.read()).done); })();
}, 120_000);

afterAll(async () => {
  closeWorkspaceHelper(socket);
  helper.kill();
  await helper.exited;
  await Bun.spawn(["sudo", "-n", "rm", "-rf", directory]).exited;
});

test("exec stdin copies binary chunks through a pipe until EOF", async () => {
  const hash = createHash("sha256");
  async function* input() {
    for (let i = 0; i < 64; i++) {
      const chunk = new Uint8Array(65539).map((_, n) => (i + n) % 256);
      hash.update(chunk);
      yield chunk;
    }
  }
  const result = await runWorkspaceProcess(socket, { user: "agents-in-the-cloud", workdir: directory,
    argv: ["sh", "-c", "cat > copy.bin && sha256sum copy.bin && wc -c < copy.bin"],
  }, { stdin: input() });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toBe(`${hash.digest("hex")}  copy.bin\n${64 * 65539}\n`);
});

test("a command exiting without reading stdin stops a backpressured producer", async () => {
  let stopped = false;
  async function* input() {
    const chunk = new Uint8Array(64 * 1024);
    try {
      for (let i = 0; i < 1024; i++) yield chunk;
      throw new Error("input was not backpressured");
    } finally { stopped = true; }
  }
  const result = await runWorkspaceProcess(socket, { user: "agents-in-the-cloud", argv: ["sh", "-c", "sleep 0.1; exit 7"] }, { stdin: input() });
  expect(result.exitCode).toBe(7);
  expect(stopped).toBe(true);
});

test("child exit releases paused stdin without waiting for next or return", async () => {
  let reading = false;
  let returned = false;
  const paused = new Promise<IteratorResult<Uint8Array>>(() => {});
  const stdin = { [Symbol.asyncIterator]() { return {
    next() { reading = true; return paused; },
    return() { returned = true; return paused; },
  }; } };
  const result = await runWorkspaceProcess(socket, { user: "agents-in-the-cloud", argv: ["sh", "-c", "exit 7"] }, { stdin });
  expect(result.exitCode).toBe(7);
  expect(reading && returned).toBe(true);
}, 2000);

test("cancelling a gRPC attachment copy removes the partial file and preserves the destination", async () => {
  const dir = join(directory, "attachment copy");
  await mkdir(dir);
  const target = join(dir, "previous.bin");
  const source = join(directory, "source.bin");
  await writeFile(target, "original");
  await writeFile(source, "");
  const size = 256 * 1024 ** 2;
  await truncate(source, size);
  const cancel = new AbortController();
  const staged = { id: crypto.randomUUID(), name: "source.bin", path: source, size, isImage: false };
  const copying = withCommandSignal(cancel.signal, () => copyAttachmentIntoWorkspace("test", staged, target, async (_id, script, options) => {
    const result = await runWorkspaceProcess(socket, { user: "agents-in-the-cloud", argv: ["sh", "-c", script] }, { stdin: options?.stdin, signal: commandSignal() });
    return { ...result, stdout: result.stdout.toString(), stderr: result.stderr.toString(), durationMs: 0 };
  }));
  while (!(await readdir(dir)).some(name => name.startsWith(".attachment.") && Bun.file(join(dir, name)).size > 0)) {
    await Promise.race([Bun.sleep(5), copying.then(() => { throw new Error("copy finished before cancellation"); })]);
  }
  cancel.abort(new Error("cancel copy"));
  await expect(copying).rejects.toThrow("cancel copy");
  expect(await readdir(dir)).toEqual(["previous.bin"]);
  expect(await Bun.file(target).text()).toBe("original");
});

test("stats decode into kinds, with zero values restored", async () => {
  const files = join(directory, "files");
  await mkdir(files);
  await writeFile(join(files, "file.md"), "hello");
  await writeFile(join(files, "empty.md"), "", { mode: 0 });
  await utimes(join(files, "file.md"), 1_700_000_000, 1_700_000_000);
  await symlink(join(files, "file.md"), join(files, "link.md"));
  const paths = ["file.md", "empty.md", "link.md", "missing.md"].map((name) => join(files, name));

  expect(await statWorkspaceFiles(socket, "agents-in-the-cloud", [...paths, files])).toEqual([
    { path: paths[0]!, kind: "regular", symlink: false, size: 5, modified: new Date(1_700_000_000_000), readable: true, canonicalPath: await realpath(paths[0]!) },
    { path: paths[1]!, kind: "regular", symlink: false, size: 0, modified: expect.any(Date), readable: false, canonicalPath: await realpath(paths[1]!) },
    { path: paths[2]!, kind: "regular", symlink: true, size: 5, modified: new Date(1_700_000_000_000), readable: true, canonicalPath: await realpath(paths[0]!) },
    { path: paths[3]!, kind: "missing" },
    { path: files, kind: "directory", symlink: false, size: expect.any(Number), modified: expect.any(Date), readable: true, canonicalPath: await realpath(files) },
  ]);
  expect(await statWorkspaceFiles(socket, "agents-in-the-cloud", [])).toEqual([]);
});

test("relative paths are refused", async () => {
  const stats = statWorkspaceFiles(socket, "agents-in-the-cloud", ["relative.md"]);
  await expect(stats).rejects.toBeInstanceOf(WorkspaceHelperError);
  await expect(stats).rejects.toMatchObject({ code: WorkspaceHelperStatus.INVALID_ARGUMENT });
});

test("an open file reads ranges of itself, longer than one helper read, even after its path is replaced", async () => {
  const path = join(directory, "large.bin");
  const content = new Uint8Array(3 * 1024 * 1024 + 5).map((_, index) => index % 251);
  await writeFile(path, content);
  const file = await openWorkspaceFile(socket, { user: "agents-in-the-cloud", path });
  try {
    expect((await file.stat()).size).toBe(content.byteLength);
    expect(await file.read(0, content.byteLength + 100)).toEqual(content);
    expect(await file.read(1_048_570, 10)).toEqual(content.subarray(1_048_570, 1_048_580));
    expect(await file.read(content.byteLength, 10)).toEqual(new Uint8Array());
    await writeFile(`${path}.new`, "replaced");
    await rename(`${path}.new`, path);
    expect(await file.read(0, 3)).toEqual(content.subarray(0, 3));
    expect((await file.stat()).size).toBe(content.byteLength);
  } finally { file.close(); }
});

test("opening a missing file or a folder fails", async () => {
  await expect(openWorkspaceFile(socket, { user: "agents-in-the-cloud", path: join(directory, "missing") })).rejects.toMatchObject({ code: WorkspaceHelperStatus.NOT_FOUND });
  await expect(openWorkspaceFile(socket, { user: "agents-in-the-cloud", path: directory })).rejects.toMatchObject({ code: WorkspaceHelperStatus.FAILED_PRECONDITION });
});
