import { AgentsInTheCloudCoreError, withCommandSignal, type JsonValue } from "@agents-in-the-cloud/core";
import { errorMessage, type WorkspaceDeletionAssessment } from "@agents-in-the-cloud/shared";
import type { WorkspaceDeletionState, WorkspaceRegistry } from "./workspace-registry.ts";

export class WorkspaceDeletionConflict extends AgentsInTheCloudCoreError {
  constructor(readonly reason: "already_deleting" | "stale_fingerprint", message: string) {
    super("workspace_not_ready", message);
  }
}

type DeletionResult =
  | { deleted: true; blocked: false }
  | { deleted: false; blocked: true; fingerprint: string; details: JsonValue }
  | { deleted: false; blocked: false; error: string };

export function createWorkspaceDeletion(options: {
  registry: WorkspaceRegistry;
  inspect(id: string): Promise<WorkspaceDeletionAssessment>;
  destroy(id: string): Promise<void>;
  cancelPreparation(id: string): Promise<void>;
  changed(id: string, state: WorkspaceDeletionState): void | Promise<void>;
}) {
  const { registry } = options;
  const evidence = new Map<string, JsonValue>();

  function requireWorkspace(id: string) {
    const entry = registry.get(id);
    if (!entry) throw new AgentsInTheCloudCoreError("workspace_not_found", `workspace not found: ${id}`);
    return entry;
  }

  function canRequest(id: string): boolean {
    const entry = requireWorkspace(id);
    if (!entry.phase.deletion) return true;
    return entry.phase.deletion.status === "blocked" || entry.phase.deletion.status === "failed";
  }

  function setState(id: string, state: WorkspaceDeletionState): void | Promise<void> {
    registry.setDeletion(id, state);
    return options.changed(id, state);
  }

  async function destroy(id: string, forced: boolean): Promise<string | undefined> {
    await setState(id, { status: "deleting", forced });
    try {
      await options.cancelPreparation(id);
      await withCommandSignal(AbortSignal.timeout(60_000), () => options.destroy(id));
      evidence.delete(id);
      registry.remove(id);
      return undefined;
    } catch (error) {
      console.error(`Workspace ${id} deletion failed`, error);
      const message = errorMessage(error);
      await setState(id, { status: "failed", forced, operation: "deleting", error: message });
      return message;
    }
  }

  function schedule(id: string, forced: boolean): DeletionResult {
    void destroy(id, forced);
    return { deleted: true, blocked: false };
  }

  async function check(id: string, confirmedFingerprint?: string): Promise<DeletionResult> {
    await setState(id, { status: "checking" });
    try {
      await options.cancelPreparation(id);
      const assessment = await withCommandSignal(AbortSignal.timeout(60_000), () => options.inspect(id));
      if (assessment.status === "blocked") {
        if (assessment.fingerprint === confirmedFingerprint) return schedule(id, true);
        evidence.set(id, assessment.details);
        await setState(id, { status: "blocked", fingerprint: assessment.fingerprint });
        return { deleted: false, blocked: true, fingerprint: assessment.fingerprint, details: assessment.details };
      }
    } catch (error) {
      const message = errorMessage(error);
      await setState(id, { status: "failed", operation: "checking", error: message });
      return { deleted: false, blocked: false, error: message };
    }
    return schedule(id, false);
  }

  async function request(id: string, input: { force?: boolean; fingerprint?: string } = {}): Promise<DeletionResult> {
    const entry = requireWorkspace(id);
    if (!canRequest(id)) throw new WorkspaceDeletionConflict("already_deleting", `workspace ${id} is not ready for deletion`);
    if (input.fingerprint !== undefined) {
      if (entry.phase.deletion?.status !== "blocked" || entry.phase.deletion.fingerprint !== input.fingerprint) throw new WorkspaceDeletionConflict("stale_fingerprint", "The deletion assessment is no longer current");
      return check(id, input.fingerprint);
    }
    if (entry.phase.deletion?.status === "blocked" && !input.force) return { deleted: false, blocked: true, fingerprint: entry.phase.deletion.fingerprint, details: evidence.get(id)! };
    const retryForced = entry.phase.deletion?.status === "failed" && entry.phase.deletion.operation === "deleting" ? entry.phase.deletion.forced : undefined;
    if (input.force || (entry.phase.kind === "provisioningPhase" && entry.phase.status === "failed") || retryForced !== undefined) return schedule(id, input.force === true || retryForced === true);
    return check(id);
  }

  return {
    request,
    canRequest,
    evidence(id: string): JsonValue | undefined {
      return evidence.get(id);
    },
    cancel(id: string): boolean {
      const entry = requireWorkspace(id);
      if (entry.phase.deletion?.status !== "blocked" && entry.phase.deletion?.status !== "failed") return false;
      registry.cancelDeletion(id);
      evidence.delete(id);
      return true;
    },
    resume(): void {
      for (const entry of registry.list()) {
        if (entry.phase.deletion?.status === "checking") void check(entry.id);
        else if (entry.phase.deletion?.status === "deleting") schedule(entry.id, entry.phase.deletion.forced);
      }
    },
    async destroyAll(ids: readonly string[]): Promise<{ deleted: number; errors: string[] }> {
      const errors: string[] = [];
      let deleted = 0;
      for (const id of ids) {
        const error = await destroy(id, true);
        if (error) errors.push(`${id}: ${error}`);
        else deleted += 1;
      }
      return { deleted, errors };
    },
  };
}
