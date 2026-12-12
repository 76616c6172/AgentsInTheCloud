import { buttonHtml } from "@agents-in-the-cloud/design-system/button";
import { contentRowHtml } from "@agents-in-the-cloud/design-system/content-row";
import { Icons } from "@agents-in-the-cloud/design-system/icons";
import { popupHtml } from "@agents-in-the-cloud/design-system/popup";
import { ids } from "@agents-in-the-cloud/agent/server/render-context";
import { LiveTranscriptRenderer } from "@agents-in-the-cloud/builtin-agent/server/render-live-transcript";
import { renderAgentPane, renderAgentPaneComposerFooter, renderPromptActions } from "@agents-in-the-cloud/builtin-agent/server/render-composer";
import { renderSlashCommandCatalog } from "@agents-in-the-cloud/agent/server/slash-commands";
import { loadInstalledSkills } from "@agents-in-the-cloud/nox-stack/server";
import { noxCheckIconHtml, noxFolderIconHtml } from "@agents-in-the-cloud/nox-projects/server";
import { domId, escapeHtml, placeLiveRegions, workspaceModuleModalFrameId, type LiveRegion } from "@agents-in-the-cloud/shared";
import type { HubProjectSummary, HubTemplateSummary, HubWorkspaceSummary } from "./bridge.ts";
import { hubModelOptionsFor } from "./model-selection.ts";
import { hubRenderContext, type HubThreadSnapshot, type HubThreadSummary } from "./runtime.ts";

export const hubHostId = "nox_hub_host";

export const noxHubIconHtml = '<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><ellipse cx="12" cy="12" rx="8.5" ry="3.2" transform="rotate(-24 12 12)"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/></svg>';

export function hubComposerControlRegions(threadId: string, busy: boolean): LiveRegion[] {
  const ctx = hubRenderContext(threadId);
  return [{ target: ids.actions(ctx), html: renderPromptActions(ctx, busy, busy, "followUp") }];
}

export async function renderHubFooter(summary: HubThreadSummary): Promise<string> {
  const { models, thinkingLevels } = await hubModelOptionsFor(summary.model ?? null);
  return renderAgentPaneComposerFooter(hubRenderContext(summary.threadId), {
    models, thinkingLevels, thinkingLevel: summary.thinkingLevel ?? thinkingLevels[0] ?? "",
    modelName: summary.model?.id, connectedProvider: models.some(model => model.available),
    compactAvailable: false, contextPercent: null, inputTokens: null, outputTokens: null, cost: null,
  });
}

function renderEmptyWelcome(templates: readonly HubTemplateSummary[], workspaces: readonly HubWorkspaceSummary[]): string {
  const activeCount = workspaces.filter((ws) => !ws.parked).length;
  const runningCount = workspaces.filter((ws) => !ws.parked && (ws.busy || ws.state === "provisioning")).length;
  const templateChips = templates.slice(0, 6).map((template) =>
    `<span class="nox-hub-welcome-chip">${escapeHtml(template.title)}</span>`,
  ).join("");
  return `<div class="nox-hub-welcome">
    <div class="nox-hub-welcome-mark">${noxHubIconHtml}</div>
    <h2 class="nox-hub-welcome-title">Hub</h2>
    <p class="nox-hub-welcome-body">Coordinate parallel work across isolated threads. Ask Hub to spin up tasks, inspect active threads, or follow up with running agents.</p>
    <div class="nox-hub-welcome-stats">
      <span>${activeCount} active thread${activeCount === 1 ? "" : "s"}</span>
      ${runningCount ? `<span>· ${runningCount} running</span>` : ""}
      ${templates.length ? `<span>· ${templates.length} template${templates.length === 1 ? "" : "s"}</span>` : ""}
    </div>
    ${templateChips ? `<div class="nox-hub-welcome-templates">${templateChips}</div>` : ""}
  </div>`;
}

function renderHubProjectScopeSelector(
  threadId: string,
  currentProjectId: string | undefined,
  projects: readonly HubProjectSummary[],
): string {
  const formId = domId("nox_hub_project_form", threadId);
  const activeProject = currentProjectId ? projects.find((project) => project.id === currentProjectId) : undefined;
  const caption = activeProject ? activeProject.name : "All Projects";
  const allItem = contentRowHtml({
    width: "fill",
    kind: "compact",
    label: { kind: "text", text: "All Projects" },
    trailingHtml: activeProject ? "" : noxCheckIconHtml,
    element: {
      tag: "button",
      attributesHtml: `type="submit" name="projectId" value="" form="${escapeHtml(formId)}" role="menuitemradio" aria-checked="${!activeProject}"`,
    },
  });
  const projectItems = projects.map((project) => contentRowHtml({
    width: "fill",
    kind: "compact",
    leadingHtml: noxFolderIconHtml,
    label: { kind: "text", text: project.name },
    trailingHtml: activeProject?.id === project.id ? noxCheckIconHtml : "",
    element: {
      tag: "button",
      attributesHtml: `type="submit" name="projectId" value="${escapeHtml(project.id)}" form="${escapeHtml(formId)}" role="menuitemradio" aria-checked="${activeProject?.id === project.id}"`,
    },
  })).join("");
  const manageItem = contentRowHtml({
    width: "fill",
    kind: "compact",
    label: { kind: "text", text: "Manage projects…" },
    element: {
      tag: "a",
      attributesHtml: `href="/projects/manage" data-turbo-frame="${workspaceModuleModalFrameId}" role="menuitem"`,
    },
  });
  const popup = popupHtml({
    id: domId("nox_hub_project_popup", threadId),
    label: "Scope Hub thread to project",
    placement: "below",
    trigger: {
      variant: "quiet",
      content: { kind: "caption", caption, iconHtml: noxFolderIconHtml },
    },
    contentHtml: `${allItem}${projectItems ? `<hr class="popup-menu__separator">${projectItems}` : ""}<hr class="popup-menu__separator">${manageItem}`,
  });
  return `<form id="${escapeHtml(formId)}" method="post" action="/hub/threads/${encodeURIComponent(threadId)}/project" data-turbo-stream="true" hidden></form><div class="nox-hub-project-scope${activeProject ? " is-scoped" : ""}">${popup}</div>`;
}

export async function renderHubSurface(options: {
  active: HubThreadSnapshot;
  projects: readonly HubProjectSummary[];
  templates: readonly HubTemplateSummary[];
  workspaces: readonly HubWorkspaceSummary[];
}): Promise<string> {
  const { active, projects, templates, workspaces } = options;
  const { summary, items, modelContext, ctx } = active;
  const threadId = summary.threadId;
  const [footer, skills] = await Promise.all([renderHubFooter(summary), loadInstalledSkills()]);

  const desktopSidebarButton = buttonHtml({
    type: "button",
    variant: "quiet",
    content: {
      kind: "icon-only",
      iconHtml: `${Icons.Sidebar}<i class="status-dot attention nox-workspace-attention" aria-hidden="true"></i>`,
      label: "Pin sidebar",
    },
    attributesHtml: 'data-show-workspace-pane aria-pressed="false" data-action="click->workspace-navigation#toggleWorkspacePanePinned"',
  });

  const mobileSidebarButton = buttonHtml({
    type: "button",
    variant: "quiet",
    content: {
      kind: "icon-only",
      iconHtml: `${Icons.Sidebar}<i class="status-dot attention nox-phone-header__attention" aria-hidden="true"></i>`,
      label: "Threads",
    },
    attributesHtml: 'data-show-workspace-list data-action="click->workspace-navigation#showWorkspacePane"',
  });

  const threadUrl = `/hub/${encodeURIComponent(threadId)}`;
  const scopedWorkspaces = summary.projectId ? workspaces.filter((ws) => ws.projectId === summary.projectId) : workspaces;
  const scopedTemplates = summary.projectId ? templates.filter((tpl) => tpl.projectId === summary.projectId) : templates;
  const welcomeHtml = items.length ? "" : renderEmptyWelcome(scopedTemplates, scopedWorkspaces);
  const projectScopeHtml = renderHubProjectScopeSelector(threadId, summary.projectId, projects);
  const regions = [
    new LiveTranscriptRenderer().renderTranscript(ctx, items, modelContext),
    ...hubComposerControlRegions(threadId, summary.busy),
    { target: ids.stats(ctx), html: footer },
    { target: ids.completionCatalog(ctx), html: renderSlashCommandCatalog([], skills, "skills") },
  ];
  const pane = await renderAgentPane(ctx, { agentId: threadId }, { regions: () => regions }, {
    moduleChannel: "nox-hub", notifications: false, background: false, initialPromptDraft: false,
    standalone: true, transcriptIntroHtml: welcomeHtml,
  });

  const shell = `<section id="nox_hub_surface" class="nox-hub-surface" data-controller="nox-hub" data-nox-hub-thread-id-value="${escapeHtml(threadId)}" data-nox-hub-location-value="${escapeHtml(threadUrl)}" data-action="keydown->nox-hub#keydown">
    <div class="nox-hub-main" data-workspace-pane-role="agent" data-workspace-agent-created="${items.length === 0}">
      <header class="nox-hub-header">
        <div class="nox-hub-header-left">
          ${desktopSidebarButton}
          <span class="nox-hub-mobile-sidebar">${mobileSidebarButton}</span>
          <span class="nox-hub-header-badge">${noxHubIconHtml}<span>Hub</span></span>
          <h1 class="nox-hub-header-title">${escapeHtml(summary.title)}</h1>
        </div>
        <div class="nox-hub-header-right">
          ${projectScopeHtml}
        </div>
      </header>
      ${pane.html}
    </div>
  </section>`;

  return placeLiveRegions(shell, regions, ids.pane(ctx));
}
