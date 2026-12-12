import { CableTopics, type CableSubscription, type WorkspaceClientControllerConstructor } from "@agents-in-the-cloud/shared";

const hubWorkspaceId = "__nox_hub__";

function workspaceIdFromHref(href: string): string | undefined {
  let url: URL;
  try {
    url = new URL(href, location.href);
  } catch {
    return undefined;
  }
  if (url.origin !== location.origin || url.search || url.hash) return undefined;
  const match = url.pathname.match(/^\/workspaces\/([^/]+)$/);
  if (!match) return undefined;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return undefined;
  }
}

function isPlainPrimaryClick(event: Event): boolean {
  if (!(event instanceof MouseEvent)) return true;
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

function syncHubSidebarSelection(): void {
  const surface = document.getElementById("nox_hub_surface");
  const activeThreadId = surface?.dataset.noxHubThreadIdValue ?? "";
  document.querySelectorAll<HTMLElement>("[data-nox-hub-thread-link]").forEach((link) => {
    const active = Boolean(activeThreadId) && link.dataset.noxHubThreadLink === activeThreadId;
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
}

function syncHubSidebarToggleState(surface: HTMLElement): void {
  const pinned = localStorage.getItem("agents-in-the-cloud:workspace-pane-pinned") === "true";
  const collapsed = surface.closest(".fixed-shell-app")?.classList.contains("is-workspace-pane-collapsed") ?? false;
  const label = pinned ? "Unpin sidebar" : "Pin sidebar";
  surface.querySelectorAll<HTMLElement>("[data-show-workspace-pane]").forEach((toggle) => {
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.setAttribute("aria-pressed", String(pinned));
    toggle.setAttribute("aria-label", label);
    toggle.setAttribute("title", label);
  });
}

function closeMobileDrawer(root: Element | null): void {
  const app = root?.closest(".fixed-shell-app");
  if (!app || !app.classList.contains("is-mobile-workspace-pane-open")) return;
  app.classList.remove("is-mobile-workspace-pane-open");
  document.dispatchEvent(new CustomEvent("agents-in-the-cloud:mobile-workspace-pane-changed"));
}

export function createHubController(Controller: WorkspaceClientControllerConstructor) {
  return class NoxHubController extends Controller {
    static values = { threadId: String, location: String };
    declare readonly element: HTMLElement;
    declare readonly threadIdValue: string;
    declare readonly locationValue: string;

    private returnUrl = "/";

    connect(): void {
      this.returnUrl = location.pathname.startsWith("/hub") ? "/" : location.href;
      const workspace = document.getElementById("workspace_detail");
      if (workspace) {
        workspace.inert = true;
        workspace.setAttribute("aria-hidden", "true");
      }
      document.dispatchEvent(new Event("agents-in-the-cloud:workspace-pane-hidden"));
      closeMobileDrawer(this.element);
      syncHubSidebarSelection();
      syncHubSidebarToggleState(this.element);

      const url = new URL(this.locationValue || "/hub", location.href).href;
      if (location.href !== url) history.pushState({}, "", url);

      document.addEventListener("workspace-selection:before-select", this.beforeWorkspaceSelect);
      document.addEventListener("agents-in-the-cloud:workspace-pane-changed", this.onWorkspacePaneChanged);
      document.addEventListener("click", this.outsideClick, true);
      this.element.addEventListener("click", this.onClick);
      window.addEventListener("popstate", this.historyChanged);
    }

    disconnect(): void {
      document.removeEventListener("workspace-selection:before-select", this.beforeWorkspaceSelect);
      document.removeEventListener("agents-in-the-cloud:workspace-pane-changed", this.onWorkspacePaneChanged);
      document.removeEventListener("click", this.outsideClick, true);
      this.element.removeEventListener("click", this.onClick);
      window.removeEventListener("popstate", this.historyChanged);
      syncHubSidebarSelection();

      queueMicrotask(() => {
        if (document.getElementById("nox_hub_surface")) return;
        this.restoreWorkspaceDetail();
      });
    }

    private restoreWorkspaceDetail(): void {
      const workspace = document.getElementById("workspace_detail");
      if (workspace) {
        workspace.inert = false;
        workspace.removeAttribute("aria-hidden");
      }
      document.dispatchEvent(new Event("agents-in-the-cloud:workspace-pane-visible"));
    }

    close(event?: Event): void {
      event?.preventDefault();
      if (!this.element.isConnected) return;
      if (location.pathname.startsWith("/hub")) history.replaceState(history.state, "", this.returnUrl);
      this.element.remove();
    }

    openWorkspace(event: Event): void {
      const link = event.currentTarget instanceof HTMLAnchorElement ? event.currentTarget : null;
      const workspaceId = link?.dataset.noxHubWorkspaceIdParam ?? (link ? workspaceIdFromHref(link.href) : undefined);
      if (!workspaceId) return;
      this.openWorkspaceById(event, workspaceId);
    }

    private openWorkspaceById(event: Event, workspaceId: string): boolean {
      if (!isPlainPrimaryClick(event)) return false;
      const row = document.querySelector<HTMLElement>(`[data-workspace-entry-id="${CSS.escape(workspaceId)}"]`);
      if (!row) return false;
      event.preventDefault();
      if (row.hasAttribute("data-workspace-parked")) {
        this.element.remove();
        this.restoreWorkspaceDetail();
        row.closest("form")?.requestSubmit();
        return true;
      }
      row.click();
      if (this.element.isConnected) {
        this.element.remove();
        this.restoreWorkspaceDetail();
      }
      return true;
    }

    private readonly onClick = (event: MouseEvent): void => {
      if (event.defaultPrevented || !isPlainPrimaryClick(event)) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || !this.element.contains(link) || link.target === "_blank") return;
      const workspaceId = link.dataset.noxHubWorkspaceIdParam ?? workspaceIdFromHref(link.href);
      if (!workspaceId) return;
      this.openWorkspaceById(event, workspaceId);
    };

    keydown(event: KeyboardEvent): void {
      if (event.key !== "Escape" || event.defaultPrevented || this.element.querySelector(":popover-open, dialog[open]")) return;
      event.preventDefault();
      this.close();
    }

    private readonly beforeWorkspaceSelect = (): void => {
      this.element.remove();
      this.restoreWorkspaceDetail();
    };

    private readonly onWorkspacePaneChanged = (): void => {
      syncHubSidebarSelection();
    };

    private readonly outsideClick = (event: MouseEvent): void => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const target = event.target instanceof Element ? event.target.closest("a, button, summary, [data-action]") : null;
      if (!target || this.element.contains(target)) return;
      const activeThreadLink = target.closest<HTMLElement>("[data-nox-hub-thread-link]");
      if (activeThreadLink && activeThreadLink.dataset.noxHubThreadLink === this.threadIdValue) {
        event.preventDefault();
        closeMobileDrawer(this.element);
        return;
      }
      if (target.closest(".fixed-shell-workspace-pane")) {
        if (target.matches('[data-workspace-entry-id], [href^="/workspaces/"], [href="/settings"], [href="/models"], [data-action*="openPicker"]')) {
          this.element.remove();
        }
      }
    };

    private readonly historyChanged = (): void => {
      if (!location.pathname.startsWith("/hub")) this.element.remove();
    };
  };
}

export function createHubSidebarController(Controller: WorkspaceClientControllerConstructor) {
  return class NoxHubSidebarController extends Controller {
    declare readonly element: HTMLElement;
    private subscription?: CableSubscription;

    connect(): void {
      syncHubSidebarSelection();
      document.addEventListener("agents-in-the-cloud:workspace-pane-changed", this.onWorkspacePaneChanged);
      const cable = window.AgentsInTheCloudCable;
      if (!cable) return;
      const identifier = CableTopics.module("nox-hub", hubWorkspaceId, {});
      this.subscription = cable.subscribe(identifier, { shownIn: this.element });
    }

    disconnect(): void {
      document.removeEventListener("agents-in-the-cloud:workspace-pane-changed", this.onWorkspacePaneChanged);
      this.subscription?.unsubscribe();
      this.subscription = undefined;
    }

    private readonly onWorkspacePaneChanged = (): void => {
      syncHubSidebarSelection();
    };
  };
}
