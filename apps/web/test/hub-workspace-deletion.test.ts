import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createHubTools } from "@agents-in-the-cloud/nox-hub/server";
import { assignWorkspaceToProject, createProject } from "@agents-in-the-cloud/nox-projects/server";
import { BACKGROUND_CONTEXT, dummyToolApi } from "../../../packages/nox-hub/test/support/tool-call.ts";
import type { WorkspaceDeletionState } from "../src/server/workspace-registry.ts";
import { createTestApp, deferred, postJson, temporaryAgentsInTheCloudDataDir } from "./support/test-web-app.ts";

const dataDir = temporaryAgentsInTheCloudDataDir();
beforeEach(dataDir.setUp);
afterEach(dataDir.tearDown);

function deleteTool(projectId?: string) {
  const tool = createHubTools({ getThreadProjectId: () => projectId }).find(tool => tool.name === "delete_workspace")!;
  expect(tool.replay).toBe("unsafe");
  return async (workspace_id: string, options: { fingerprint?: string; force?: boolean } = {}) => {
    const { output } = await tool.execute({ workspace_id, ...options }, dummyToolApi, BACKGROUND_CONTEXT);
    const part = output?.[0];
    if (part?.type !== "text") throw new Error("Expected a JSON deletion result");
    return JSON.parse(part.text);
  };
}

test.each(["running", "parked", "setup_failed"])("delete_workspace schedules an in-scope %s worker", async state => {
  const calls: string[] = [];
  const { registry } = createTestApp({
    reviewRuntime: {
      start: async id => { calls.push(`start ${id}`); },
      stop: async id => { calls.push(`stop ${id}`); },
    },
    inspect: async (id) => { calls.push(`inspect ${id}`); return []; },
    destroy: async (id) => { calls.push(`destroy ${id}`); },
  });
  await registry.seed([{ id: "worker", title: "Worker", parked: state === "parked", provisioning: state === "setup_failed" }]);
  if (state === "setup_failed") registry.setProvisioningState("worker", "failed", "setup failed");
  const project = await createProject("Alpha");
  await assignWorkspaceToProject("worker", project.id);

  expect(await deleteTool(project.id)("worker")).toEqual({ status: "scheduled", workspace_id: "worker" });
  while (registry.get("worker")) await Bun.sleep(1);
  expect(calls).toEqual([
    ...(state === "parked" ? ["start worker"] : []),
    "inspect worker",
    ...(state === "parked" ? ["stop worker"] : []),
    "destroy worker",
  ]);
});

test("a failed restart does not discard unreviewed work without force", async () => {
  const destroy = mock(async () => {});
  const { registry } = createTestApp({ inspect: async () => ["unpushed commit"], destroy });
  await registry.seed([{ id: "worker", title: null }]);
  registry.startProvisioning("worker");
  registry.setProvisioningState("worker", "failed", "restart failed");
  const remove = deleteTool();
  expect(await remove("worker", { force: false })).toMatchObject({ status: "blocked", details: { risks: ["unpushed commit"] } });
  expect(destroy).not.toHaveBeenCalled();
  expect((await remove("worker", { force: true })).status).toBe("scheduled");
  while (registry.get("worker")) await Bun.sleep(1);
  expect(destroy).toHaveBeenCalledTimes(1);
});

test.each(["cancel", "fingerprint", "force", "inspection failure"])("parked deletion review: %s", async decision => {
  let started = false;
  const start = mock(async () => { started = true; });
  const stop = mock(async () => { started = false; });
  const persistParked = mock(async () => {});
  const destroy = mock(async () => {});
  const { app, registry } = createTestApp({ reviewRuntime: { start, stop }, persistParked, destroy, inspect: async () => {
    expect(started).toBe(true);
    if (decision === "inspection failure") throw new Error("Git unavailable");
    return ["uncommitted file"];
  } });
  await registry.seed([{ id: "worker", title: null, parked: true }]);
  const remove = deleteTool();
  const result = await remove("worker", { force: false });
  const status = decision === "inspection failure" ? "failed" : "blocked";
  expect(result.status).toBe(status);
  expect(registry.get("worker")).toMatchObject({ parked: true, phase: { kind: "deletingPhase", deletion: { status } } });
  expect(started).toBe(false);
  expect(destroy).not.toHaveBeenCalled();
  if (decision === "cancel" || decision === "inspection failure") {
    expect(await (await app.fetch(postJson("/workspaces/worker/delete/cancel", {}))).json()).toEqual({ cancelled: true });
    expect(registry.get("worker")).toMatchObject({ parked: true, phase: { kind: "runningPhase" } });
    expect(started).toBe(false);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(destroy).not.toHaveBeenCalled();
  } else {
    expect((await remove("worker", decision === "force" ? { force: true } : { fingerprint: result.fingerprint })).status).toBe("scheduled");
    while (registry.get("worker")) await Bun.sleep(1);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(start.mock.calls.length);
  }
  expect(start).toHaveBeenCalledTimes(decision === "fingerprint" ? 2 : 1);
  expect(persistParked).not.toHaveBeenCalled();
});

test.each(["retry", "persistent failure", "unpark", "restart"])("cancel after review fails to stop a parked container: %s", async scenario => {
  let running = false;
  let stopAttempts = 0;
  let persisted: Record<string, WorkspaceDeletionState> = {};
  const options = {
    deletionStore: {
      load: async () => structuredClone(persisted),
      save: async (values: typeof persisted) => { persisted = structuredClone(values); },
    },
    reviewRuntime: {
      start: async () => { running = true; },
      stop: async () => {
        if (++stopAttempts === 1 || scenario === "persistent failure") throw new Error("Container stop failed");
        running = false;
      },
    },
  };
  const workspaces = [{ id: "worker", title: null, parked: true }];
  let { app, registry } = createTestApp(options);
  await registry.seed(workspaces);
  expect(await deleteTool()("worker")).toMatchObject({ status: "failed", error: expect.stringContaining("Container stop failed") });
  expect(running).toBe(true);
  const failed = registry.get("worker")?.phase.deletion;
  expect(failed).toMatchObject({ status: "failed", operation: "checking" });

  if (scenario === "restart") {
    ({ app, registry } = createTestApp(options));
    await registry.seed(workspaces);
    expect(registry.get("worker")?.phase.deletion).toEqual(failed);
  }
  if (scenario === "unpark") registry.setParked("worker", false);

  const response = await app.fetch(postJson("/workspaces/worker/delete/cancel", {}));
  if (scenario === "persistent failure") {
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { message: "Container stop failed" } });
    expect(registry.get("worker")).toMatchObject({ parked: true, phase: { deletion: failed } });
    expect(running).toBe(true);
  } else {
    expect(await response.json()).toEqual({ cancelled: true });
    const parked = scenario !== "unpark";
    expect(running).toBe(!parked);
    expect(registry.get("worker")).toMatchObject({ parked, phase: { kind: "runningPhase" } });
  }
});

test.each(["fingerprint", "force"])("blocked deletion returns evidence and accepts a %s retry", async confirmation => {
  const risks = ["uncommitted file", "uncopied review comment"];
  const inspect = mock(async () => risks);
  const destroy = mock(async () => {});
  const { registry } = createTestApp({ inspect, destroy });
  await registry.seed([{ id: "worker", title: "Worker" }]);
  const remove = deleteTool();

  const blocked = await remove("worker");
  expect(blocked).toEqual({ status: "blocked", workspace_id: "worker", fingerprint: expect.any(String), details: { risks } });
  expect(await remove("worker")).toEqual(blocked);
  expect(await remove("worker", { fingerprint: "stale" })).toEqual({ status: "conflict", workspace_id: "worker", reason: "stale_fingerprint" });
  expect(destroy).not.toHaveBeenCalled();
  expect(await remove("worker", confirmation === "force" ? { force: true } : { fingerprint: blocked.fingerprint })).toEqual({ status: "scheduled", workspace_id: "worker" });
  while (registry.get("worker")) await Bun.sleep(1);
  expect(inspect).toHaveBeenCalledTimes(confirmation === "force" ? 1 : 2);
  expect(destroy).toHaveBeenCalledTimes(1);
});

test("an in-flight deletion cannot be forced or confirmed twice", async () => {
  const finish = deferred();
  const destroy = mock(() => finish.promise);
  const { registry } = createTestApp({ destroy });
  await registry.seed([{ id: "worker", title: "Worker" }]);
  const remove = deleteTool();
  expect((await remove("worker")).status).toBe("scheduled");
  for (const options of [{ force: true }, { fingerprint: "old" }]) {
    expect(await remove("worker", options)).toEqual({ status: "conflict", workspace_id: "worker", reason: "already_deleting" });
  }
  finish.resolve();
  while (registry.get("worker")) await Bun.sleep(1);
  expect(destroy).toHaveBeenCalledTimes(1);
});

test("a failed safety check reports its error without scheduling destruction", async () => {
  const destroy = mock(async () => {});
  const { registry } = createTestApp({ inspect: async () => { throw new Error("Git unavailable"); }, destroy });
  await registry.seed([{ id: "worker", title: "Worker" }]);
  expect(await deleteTool()("worker")).toEqual({ status: "failed", workspace_id: "worker", error: expect.stringMatching(/Safety review failed: Git unavailable.*force: true/) });
  expect(destroy).not.toHaveBeenCalled();
});
