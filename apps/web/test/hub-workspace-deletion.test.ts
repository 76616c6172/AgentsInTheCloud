import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createHubTools } from "@agents-in-the-cloud/nox-hub/server";
import { assignWorkspaceToProject, createProject } from "@agents-in-the-cloud/nox-projects/server";
import { BACKGROUND_CONTEXT, dummyToolApi } from "../../../packages/nox-hub/test/support/tool-call.ts";
import { createTestApp, deferred, temporaryAgentsInTheCloudDataDir } from "./support/test-web-app.ts";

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
    persistParked: async (id, parked) => { calls.push(`park ${id} ${parked}`); },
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
    ...(state === "parked" ? ["park worker false"] : []),
    ...(state === "setup_failed" ? [] : ["inspect worker"]),
    "destroy worker",
  ]);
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
  expect(await deleteTool()("worker")).toEqual({ status: "failed", workspace_id: "worker", error: "Git unavailable" });
  expect(destroy).not.toHaveBeenCalled();
});
