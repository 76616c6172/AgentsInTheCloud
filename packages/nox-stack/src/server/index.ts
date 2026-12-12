import { buttonHtml } from "@agents-in-the-cloud/design-system/button";
import { dialogHtml } from "@agents-in-the-cloud/design-system/dialog";
import { Icons } from "@agents-in-the-cloud/design-system/icons";
import { progressButtonHtml } from "@agents-in-the-cloud/design-system/progress-button";
import { transientFeedbackHtml } from "@agents-in-the-cloud/design-system/transient-feedback";
import {
  errorMessage,
  escapeHtml,
  turboStream,
  turboStreamResponse,
  type SettingsContribution,
  type WorkspaceModule,
  type WorkspaceServerModuleContext,
} from "@agents-in-the-cloud/shared";
import { NoxStackConflictError, NoxStackUpdateManager, type NoxStackSnapshot } from "./manager.ts";

export {
  expandInstalledHubSkillCommand,
  installNoxStackTarball,
  loadInstalledSkills,
  noxStackContainerLivePath,
  noxStackLiveDir,
  readInstalledHubStackPrompt,
} from "./install.ts";
export {
  defaultNoxStackBranch,
  defaultNoxStackRepositoryUrl,
  normalizeNoxStackBranch,
  parseGitHubRepositoryUrl,
  readNoxStackStore,
  writeNoxStackStore,
  type InstalledNoxStackRecord,
  type NoxStackStoreState,
} from "./store.ts";
export { NoxStackConflictError, NoxStackUpdateManager, type NoxStackManagerDeps, type NoxStackSnapshot } from "./manager.ts";

const sidebarContributionId = "nox-stack-update";

type ControlSurface = "settings" | "sidebar";

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

function renderCheckButton(state: "initial" | "in-progress"): string {
  return progressButtonHtml({
    initialContent: { kind: "text", text: "Check now" },
    progressContent: { kind: "text", text: "Checking…" },
    state,
    variant: "secondary",
    type: "submit",
  });
}

function renderCheckForm(): string {
  return `<form method="post" action="/nox-stack/check-now" data-turbo="true">${renderCheckButton("initial")}</form>`;
}

function renderCheckFeedback(state: "initial" | "in-progress", feedback?: string): string {
  return transientFeedbackHtml({
    element: { tag: "div" },
    initialContent: { kind: "html", html: state === "initial" ? renderCheckForm() : renderCheckButton("in-progress") },
    feedbackContent: { kind: "html", html: `<span class="transient-feedback__status">${escapeHtml(feedback ?? "Skills are up to date!")}</span>` },
    state: feedback ? "feedback" : "initial",
  });
}

function renderDownloadControl(snapshot: NoxStackSnapshot): string {
  const caption = snapshot.installed ? "Download update" : "Download skills";
  const content = {
    initialContent: { kind: "text" as const, text: caption },
    progressContent: { kind: "text" as const, text: "Downloading…" },
    variant: "primary" as const,
    type: "submit" as const,
  };
  if (snapshot.state === "downloading") return progressButtonHtml({ ...content, state: "in-progress" });
  return `<form method="post" action="/nox-stack/download" data-turbo="true">${progressButtonHtml({ ...content, state: "initial" })}</form>`;
}

function renderNotesButton(snapshot: NoxStackSnapshot, surface: ControlSurface): string {
  if (!snapshot.target || snapshot.state === "idle" || snapshot.state === "checking") return "";
  return `<form method="get" action="/nox-stack/notes" data-turbo="true" data-turbo-frame="nox_stack_notes_${surface}"><input type="hidden" name="surface" value="${surface}">${buttonHtml({ type: "submit", variant: "secondary", content: { kind: "caption", caption: "What’s new" } })}</form>`;
}

function renderControl(snapshot: NoxStackSnapshot, feedback?: string): string {
  if (snapshot.state === "checking") return renderCheckFeedback("in-progress");
  if ((snapshot.state === "failed" && !snapshot.target) || snapshot.state === "idle") {
    return renderCheckFeedback("initial", feedback);
  }
  return renderDownloadControl(snapshot);
}

function renderError(snapshot: NoxStackSnapshot): string {
  if (!snapshot.error) return "";
  const dismiss = buttonHtml({
    type: "submit",
    variant: "secondary",
    content: { kind: "icon-only", iconHtml: Icons.Close, label: "Dismiss skills update error" },
  });
  return `<div role="alert"><p>${escapeHtml(snapshot.error)}</p><form method="post" action="/nox-stack/dismiss-error" data-turbo="true">${dismiss}</form></div>`;
}

function sidebarDescription(snapshot: NoxStackSnapshot): string {
  switch (snapshot.state) {
    case "available":
      return snapshot.installed
        ? `Skills update available (${shortSha(snapshot.target?.sha ?? "")}).`
        : `Skills ready to download (${shortSha(snapshot.target?.sha ?? "")}).`;
    case "downloading":
      return "Downloading skills update…";
    case "failed":
      return "Skills update needs attention.";
    default:
      return "";
  }
}

function settingsDescription(snapshot: NoxStackSnapshot): string {
  if (snapshot.state === "checking") return "Checking GitHub for skill updates…";
  if (snapshot.state === "downloading") return "Downloading and installing skills…";
  if (snapshot.state === "available" && snapshot.target) {
    const installedPart = snapshot.installed ? `Installed ${shortSha(snapshot.installed.sha)} · ` : "Not installed yet · ";
    return `${installedPart}Update ${shortSha(snapshot.target.sha)} available: ${snapshot.target.message}`;
  }
  if (snapshot.state === "failed") return "Could not finish checking or downloading skills.";
  if (snapshot.installed) {
    return `Installed ${shortSha(snapshot.installed.sha)} (${snapshot.installed.skillCount} skills, ${snapshot.installed.agentCount} agents) · ${snapshot.installed.message}`;
  }
  return "Check GitHub to download your curated skills.";
}

export function renderNoxStackSidebarRow(snapshot: NoxStackSnapshot): string {
  if (snapshot.state === "idle" || snapshot.state === "checking") return "";
  const description = sidebarDescription(snapshot);
  return `<section class="nox-stack-sidebar-section"><div id="nox_stack_sidebar_row" class="nox-stack-sidebar-row">${description ? `<p>${escapeHtml(description)}</p>` : ""}<div class="nox-stack-actions">${renderControl(snapshot)}${renderNotesButton(snapshot, "sidebar")}</div>${renderError(snapshot)}<turbo-frame id="nox_stack_notes_sidebar"></turbo-frame></div></section>`;
}

export function renderNoxStackSettings(snapshot: NoxStackSnapshot, options: { checked?: boolean; updated?: boolean } = {}): string {
  const feedback = options.updated ? "Skills updated!" : options.checked && snapshot.state === "idle" ? "Skills are up to date!" : undefined;
  const control = renderControl(snapshot, feedback);
  const saveButton = buttonHtml({
    type: "submit",
    variant: "secondary",
    content: { kind: "caption", caption: "Save source" },
    disabled: snapshot.state === "downloading",
  });
  return `<section class="settings-sec nox-stack-settings-control" id="settings-sec-nox-stack">
    <div class="nox-stack-settings-summary">
      <h2>Skills</h2>
      <p class="settings-sub">${escapeHtml(settingsDescription(snapshot))}</p>
    </div>
    <div class="nox-stack-actions">${control}${renderNotesButton(snapshot, "settings")}</div>
    ${renderError(snapshot)}
    <form class="nox-stack-repo-form" method="post" action="/nox-stack/config" data-turbo="true">
      <div class="nox-stack-repo-field">
        <label for="nox-stack-repo-url">GitHub repository</label>
        <input id="nox-stack-repo-url" class="text-field" type="url" name="repositoryUrl" value="${escapeHtml(snapshot.repositoryUrl)}" required>
      </div>
      <div class="nox-stack-branch-field">
        <label for="nox-stack-branch">Branch</label>
        <input id="nox-stack-branch" class="text-field" type="text" name="branch" value="${escapeHtml(snapshot.branch)}" required>
      </div>
      ${saveButton}
    </form>
    <turbo-frame id="nox_stack_notes_settings"></turbo-frame>
  </section>`;
}

async function renderChangesDialogBody(manager: NoxStackUpdateManager): Promise<string> {
  const history = await manager.changeHistory();
  const rows = history.commits.map((commit) => {
    const date = commit.date ? ` · ${commit.date.slice(0, 10)}` : "";
    return `<li><span class="nox-stack-commit-meta">${escapeHtml(shortSha(commit.sha))}${escapeHtml(date)}</span><span>${escapeHtml(commit.message)}</span></li>`;
  }).join("");
  const listHtml = rows ? `<ul class="nox-stack-commits">${rows}</ul>` : "<p>No commit summary available.</p>";
  return `${listHtml}<p><a href="${escapeHtml(history.compareUrl)}" target="_blank" rel="noopener noreferrer">View changes on GitHub</a></p>`;
}

let activeContext: WorkspaceServerModuleContext | undefined;

const manager = new NoxStackUpdateManager({
  onRender(snapshot, options) {
    const sidebarHtml = renderNoxStackSidebarRow(snapshot);
    activeContext?.globalSidebarContributions.set(sidebarContributionId, sidebarHtml || undefined, [
      { target: "settings-sec-nox-stack", html: renderNoxStackSettings(snapshot, options), action: "replace" },
    ]);
  },
});

const noxStackSettingsContribution: SettingsContribution = {
  id: "nox-stack",
  label: "Skills",
  order: 16,
  render: async () => renderNoxStackSettings(manager.snapshot()),
};

export function createNoxStackRouteHandler(stackManager: NoxStackUpdateManager): (request: Request, url: URL) => Promise<Response | undefined> {
  return async (request, url) => {
    if (url.pathname === "/nox-stack/status" && request.method === "GET") {
      return Response.json(stackManager.snapshot());
    }
    if (url.pathname === "/nox-stack/notes" && request.method === "GET") {
      const surface = url.searchParams.get("surface");
      if (surface !== "settings" && surface !== "sidebar") {
        return new Response("Missing skills update control surface", { status: 400 });
      }
      let bodyHtml: string;
      try {
        bodyHtml = await renderChangesDialogBody(stackManager);
      } catch (error) {
        bodyHtml = `<p role="alert">${escapeHtml(errorMessage(error))}</p><p>You can still download the skills update.</p>`;
      }
      const dialog = dialogHtml({
        element: { attributesHtml: "data-dialog-auto-show" },
        iconHtml: "",
        titleCaption: "Skills update",
        bodyHtml,
      });
      return new Response(`<turbo-frame id="nox_stack_notes_${surface}">${dialog}</turbo-frame>`, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    if (url.pathname === "/nox-stack/check-now" && request.method === "POST") {
      await stackManager.checkNow({ announceCurrent: true }).catch(() => {});
      return turboStreamResponse(
        turboStream("replace", "settings-sec-nox-stack", renderNoxStackSettings(stackManager.snapshot(), { checked: true }), { method: "morph" }),
      );
    }
    if (url.pathname === "/nox-stack/download" && request.method === "POST") {
      try {
        void stackManager.startDownload();
      } catch (error) {
        if (!(error instanceof NoxStackConflictError)) throw error;
        return turboStreamResponse(
          turboStream("replace", "settings-sec-nox-stack", renderNoxStackSettings(stackManager.snapshot()), { method: "morph" }),
          { status: 409 },
        );
      }
      return turboStreamResponse("");
    }
    if (url.pathname === "/nox-stack/config" && request.method === "POST") {
      const form = await request.formData();
      const repositoryUrl = String(form.get("repositoryUrl") ?? "");
      const branch = String(form.get("branch") ?? "");
      try {
        await stackManager.updateRepository(repositoryUrl, branch);
      } catch (error) {
        const snapshot = { ...stackManager.snapshot(), error: errorMessage(error) };
        return turboStreamResponse(
          turboStream("replace", "settings-sec-nox-stack", renderNoxStackSettings(snapshot), { method: "morph" }),
          { status: 400 },
        );
      }
      return turboStreamResponse(
        turboStream("replace", "settings-sec-nox-stack", renderNoxStackSettings(stackManager.snapshot(), { checked: true }), { method: "morph" }),
      );
    }
    if (url.pathname === "/nox-stack/dismiss-error" && request.method === "POST") {
      stackManager.clearError();
      return turboStreamResponse(
        turboStream("replace", "settings-sec-nox-stack", renderNoxStackSettings(stackManager.snapshot()), { method: "morph" }),
      );
    }
    return undefined;
  };
}

export const agentsInTheCloudServerModule: WorkspaceModule = {
  id: "nox-stack",
  settingsContributions: [noxStackSettingsContribution],
  staticFiles: {
    "/nox-stack.css": { url: new URL("../client/style.css", import.meta.url), contentType: "text/css; charset=utf-8" },
  },
  async initialize(context) {
    activeContext = context;
    await manager.initialize(context);
  },
  routes: [{ handle: createNoxStackRouteHandler(manager) }],
  openApiPaths: {
    "/nox-stack/status": { get: { summary: "Read Nox Stack skills update status", responses: { "200": { description: "Current skills status" } } } },
    "/nox-stack/check-now": { post: { summary: "Check GitHub for Nox Stack skills updates", responses: { "200": { description: "Turbo Stream update" } } } },
    "/nox-stack/download": { post: { summary: "Download and install pending Nox Stack skills update", responses: { "200": { description: "Turbo Stream update" } } } },
  },
};
