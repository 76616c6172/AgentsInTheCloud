import { phoneLayoutMediaQuery } from "@agents-in-the-cloud/shared";
import { DesktopChordCapture, desktopFrameMode, type DesktopFrameMessage, parseDesktopFrameMessage, type DesktopHotkeyIntent, type DesktopPane, type DesktopParentMessage } from "@agents-in-the-cloud/shared/desktop-hotkeys";
import { adjacentDestination, orderedDestinations } from "./destination-order.ts";
import { controllerForElement, workspaceNavigationController } from "./workspace-controller-registry.ts";

const sidebar = ".fixed-shell-workspace-pane";
const thread = 'button[data-workspace-entry-id], a[href^="/hub/"][data-nox-hub-thread-link]';
const mount = ".workspace-detail-mount.visible";
const hub = "#nox_hub_surface";
const managedFrame = "[data-workspace-pane-role] iframe";
const blocking = `dialog[open], ${mount} .fixed-shell-main[inert], ${mount} .workspace-boot .main[inert]`;

function visible(element: Element): boolean {
  return !element.closest("[inert], [hidden], details:not([open]) > :not(summary)") && element.checkVisibility({ visibilityProperty: true });
}

function focus(element: HTMLElement): void {
  if (element.tabIndex < 0 && !element.hasAttribute("tabindex")) element.tabIndex = -1;
  element.focus({ preventScroll: true });
}

function focusThread(element: HTMLElement): void {
  focus(element);
  element.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export class DesktopFocus {
  private activePane: DesktopPane | null = null;
  private readonly media = matchMedia(phoneLayoutMediaQuery);
  private readonly listeners = new AbortController();
  private readonly observer = new MutationObserver(() => this.syncMode());
  private previousPane: "agent" | "work" = "agent";
  private sidebarThreadTabCycle = false;
  private sidebarRow?: { element: HTMLElement; index: number };
  private readonly sidebarUpdates = new MutationObserver(() => { if (this.sidebarRow) this.sync(); });
  private readonly chords = new DesktopChordCapture();
  private pendingSlot?: HTMLElement;
  private readonly readiness = new MutationObserver(() => this.tryHandoff());
  private frameMode?: boolean;

  constructor(private readonly shell: HTMLElement) {}

  get desktop(): boolean { return !this.media.matches; }
  private get enabled(): boolean { return this.desktop && !document.querySelector(blocking); }
  private get presentation(): HTMLElement | null { return this.shell.querySelector(`${mount} .fixed-workspace-presentation`); }

  connect(): void {
    const options = { capture: true, signal: this.listeners.signal };
    for (const type of ["focusin", "pointerdown"]) window.addEventListener(type, event => {
      this.cancelHandoff();
      this.set(this.paneOf(event.target));
      if (type === "focusin" && this.activePane === "sidebar") {
        const row = event.target instanceof HTMLElement && event.target.matches(thread) ? event.target : undefined;
        this.sidebarRow = row && { element: row, index: this.threads().indexOf(row) };
      }
    }, options);
    this.shell.addEventListener("focusout", event => {
      if (!(event.relatedTarget instanceof HTMLElement && event.relatedTarget.matches(thread))) this.sidebarThreadTabCycle = false;
    }, options);
    window.addEventListener("blur", () => {
      this.chords.suppressedCodes.clear();
      this.cancelHandoff();
      setTimeout(() => { if (!this.listeners.signal.aborted) this.sync(); });
    }, { signal: this.listeners.signal });
    window.addEventListener("focus", this.sync, { signal: this.listeners.signal });
    window.addEventListener("message", this.receive, options);
    this.media.addEventListener("change", this.syncMode, options);
    document.addEventListener("toggle", event => { if (event.target instanceof HTMLDialogElement) this.syncMode(); }, options);
    document.addEventListener("load", event => {
      if (event.target instanceof HTMLIFrameElement && event.target.matches(managedFrame)) {
        if (this.enabled && document.hasFocus() && event.target === document.activeElement) this.focusSurface(event.target);
        else { this.configure(event.target); this.tryHandoff(); }
      }
    }, options);
    document.addEventListener("file-editor:attached", () => this.tryHandoff(), options);
    this.shell.addEventListener("inline-content:desktop-intent", event => {
      if (event instanceof CustomEvent && event.target instanceof HTMLIFrameElement && event.target.matches('[data-inline-content-target="frame"][srcdoc]')) this.receiveFrame(event.target, event.detail);
    }, options);
    for (const type of ["agents-in-the-cloud:presentation-changed", "agents-in-the-cloud:workspace-pane-changed"]) document.addEventListener(type, this.syncMode, options);
    document.addEventListener("click", event => {
      if (event.target instanceof Element && event.target.closest(thread) && workspaceNavigationController()?.dismissKeyboardSidebar()) this.focusPane("agent");
    }, { signal: this.listeners.signal });
    this.sidebarUpdates.observe(this.shell.querySelector(sidebar)!, { childList: true, attributes: true, subtree: true });
    this.observer.observe(document.body, { attributes: true, attributeFilter: ["open", "inert"], subtree: true });
    for (const host of this.shell.querySelectorAll("#nox_hub_host, .workspace-detail-host")) this.observer.observe(host, { childList: true });
    this.syncMode();
  }

  disconnect(): void {
    this.listeners.abort();
    this.observer.disconnect();
    this.sidebarUpdates.disconnect();
    this.cancelHandoff();
    this.set(null);
  }

  private readonly sync = (): void => {
    const row = this.sidebarRow;
    const active = document.activeElement;
    if (row && this.enabled && document.hasFocus() && (active === document.body || (active === row.element && !visible(row.element)))) {
      const items = this.threads();
      focusThread(items[Math.min(row.index, items.length - 1)] ?? this.sidebarFallback());
    }
    this.set(document.hasFocus() ? this.paneOf(document.activeElement) : null);
    this.tryHandoff();
  };
  private readonly syncMode = (): void => {
    if (this.frameMode !== this.enabled) {
      this.frameMode = this.enabled;
      this.shell.querySelectorAll<HTMLIFrameElement>(managedFrame).forEach(frame => this.configure(frame));
    }
    this.sync();
  };
  private configure(frame: HTMLIFrameElement): void {
    const origin = frame.dataset.desktopFrameOrigin ?? (frame.matches('[data-inline-content-target="frame"]') ? "*" : undefined);
    if (origin) frame.contentWindow?.postMessage({ kind: desktopFrameMode, enabled: this.enabled }, origin);
  }

  private paneOf(target: EventTarget | null): DesktopPane | null {
    if (!this.desktop || !(target instanceof Element) || !this.shell.contains(target) || !visible(target)) return null;
    if (target.closest(sidebar)) return "sidebar";
    if (this.shell.querySelector(hub)) return target.closest(hub) ? "agent" : null;
    if (target.closest('[data-workspace-pane-role]:not(.is-active)')) return null;
    if (target.closest(`${mount} .fixed-shell-work-pane`)) return "work";
    if (target.closest(`${mount} .fixed-shell-agent-pane, ${mount} .workspace-boot, .workspace-empty-artwork`) || target.matches(".fixed-shell-app-main")) return "agent";
    return null;
  }

  private set(pane: DesktopPane | null): void {
    if (!this.enabled) pane = null;
    if (this.activePane === "sidebar" && pane !== "sidebar") workspaceNavigationController()?.dismissKeyboardSidebar();
    if (pane !== "sidebar") {
      this.sidebarRow = undefined;
      this.sidebarThreadTabCycle = false;
      if (pane) this.previousPane = pane;
    }
    if (!pane || pane !== this.activePane) this.cancelHandoff();
    this.activePane = pane;
    if (pane) this.shell.dataset.desktopFocusedPane = pane;
    else delete this.shell.dataset.desktopFocusedPane;
  }

  private readonly receive = (event: MessageEvent): void => {
    const frame = document.activeElement;
    if (!(frame instanceof HTMLIFrameElement) || event.source !== frame.contentWindow || event.origin === "null" || event.origin !== frame.dataset.desktopFrameOrigin) return;
    const message = parseDesktopFrameMessage(event.data);
    if (message) this.receiveFrame(frame, message);
  };

  private receiveFrame(frame: HTMLIFrameElement, message: DesktopFrameMessage): void {
    if (!this.enabled || !document.hasFocus() || document.activeElement !== frame || !frame.closest(`${mount} [data-workspace-pane-role].is-active`)) return;
    const pane = this.paneOf(frame);
    if (pane !== "work" && pane !== "agent") return;
    this.set(pane);
    if (message.kind === "agents-in-the-cloud:desktop-hotkey") {
      this.chords.suppressedCodes.add(message.code);
      this.run(message.intent);
    }
  }

  run(intent: DesktopHotkeyIntent): void {
    if (!this.enabled) return;
    if (intent.type === "focus-pane") this.focusPane(intent.pane);
    else if (this.activePane && this.activePane !== "sidebar") this.cycle(this.activePane, intent.direction);
  }

  handleKey(event: KeyboardEvent): boolean {
    if (this.chords.capture(event, this.enabled, intent => this.run(intent))) return true;
    if (!this.enabled) return false;
    const target = event.target;
    if (event.type !== "keydown" || this.activePane !== "sidebar" || !(target instanceof HTMLElement) || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return false;
    if (target.closest('.is-picking-template, input, textarea, select, [contenteditable], [data-nox-renaming], [popover], [role="menu"]')) return false;
    if (event.key === "Escape" && !document.querySelector(":popover-open")) {
      const dismissed = workspaceNavigationController()?.dismissKeyboardSidebar();
      if (!dismissed && !this.sidebarThreadTabCycle) return false;
      this.sidebarThreadTabCycle = false;
      this.focusPane(this.previousPane);
    } else if (!target.matches(thread)) return false;
    else if (event.key === " " && target instanceof HTMLAnchorElement) target.click();
    else if ((event.key === "Tab" && this.sidebarThreadTabCycle) || event.key === "ArrowUp" || event.key === "ArrowDown") {
      const destinations = this.threads();
      if (event.key === "Tab" && destinations.length <= 1) {
        this.sidebarThreadTabCycle = false;
        return false;
      }
      const next = adjacentDestination(destinations, target, event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey) ? -1 : 1);
      if (!next) return false;
      focusThread(next);
    } else return false;
    event.preventDefault(); event.stopImmediatePropagation();
    return true;
  }

  private threads(): HTMLElement[] {
    return orderedDestinations(this.shell.querySelector(sidebar)!.querySelectorAll<HTMLElement>(thread), visible);
  }

  private sidebarFallback(): HTMLElement {
    const panel = this.shell.querySelector<HTMLElement>(sidebar)!;
    return [...panel.querySelectorAll<HTMLElement>('.is-picking-template button, [data-nox-filter-chip]')].find(visible) ?? panel;
  }

  private control(slot: HTMLElement, pane: DesktopPane): HTMLElement | undefined {
    const primary = pane === "agent" ? slot.querySelector<HTMLElement>(".agent-composer-open textarea.composer-input")
      : slot.querySelector(".file-editor-host diffs-container")?.shadowRoot?.querySelector<HTMLElement>('[contenteditable="true"]');
    if (primary && visible(primary)) return primary;
    const selector = pane === "agent" ? ".gespenst__input" : '.gespenst__input, [contenteditable="true"], iframe';
    return [...slot.querySelectorAll<HTMLElement>(selector)].find(element => visible(element) && !(element instanceof HTMLIFrameElement && element.contentDocument?.URL === "about:blank"));
  }

  private focusSurface(surface: HTMLElement): void {
    if (!(surface instanceof HTMLIFrameElement)) { focus(surface); return; }
    const suppressedCodes = [...this.chords.suppressedCodes];
    focus(surface);
    this.configure(surface);
    const origin = surface.dataset.desktopFrameOrigin;
    if (origin) surface.contentWindow?.postMessage({ kind: "agents-in-the-cloud:focus-surface", suppressedCodes } satisfies DesktopParentMessage, origin);
  }

  private tryHandoff(): void {
    const slot = this.pendingSlot;
    if (!slot) return;
    const pane = this.paneOf(slot);
    if (!this.enabled || !pane || pane !== this.activePane || document.activeElement !== slot) { this.cancelHandoff(); return; }
    const control = this.control(slot, pane);
    if (control) {
      this.cancelHandoff();
      this.focusSurface(control);
    }
  }

  private cancelHandoff(): void {
    this.readiness.disconnect();
    this.pendingSlot = undefined;
  }

  private focusPane(pane: DesktopPane): void {
    const presentation = this.presentation;
    if (pane !== "work" && presentation?.classList.contains("is-work-pane-focused")) presentation.querySelector<HTMLButtonElement>("[data-collapse-work-pane]")!.click();
    if (pane === "sidebar") {
      workspaceNavigationController()?.revealWorkspacePaneForKeyboard();
      const items = this.threads();
      const current = this.shell.querySelector<HTMLElement>(hub)?.dataset.noxHubThreadIdValue;
      const row = items.find(item => current ? item.dataset.noxHubThreadLink === current : item.matches('[aria-current="page"]')) ?? items[0];
      focusThread(row ?? this.sidebarFallback());
      this.sidebarThreadTabCycle = document.activeElement === row;
      this.set(this.paneOf(document.activeElement));
      return;
    }
    const hubSurface = this.shell.querySelector<HTMLElement>(hub);
    if (hubSurface) {
      if (pane === "agent") focus(this.control(hubSurface, pane) ?? hubSurface.querySelector<HTMLElement>('[data-agent-composer-target="opener"]')!);
      return;
    }
    const selector = `[data-workspace-pane-role="${pane}"]`;
    let slot = presentation?.querySelector<HTMLElement>(`${selector}.is-active`);
    if (pane === "work" && (!slot || !visible(slot))) {
      slot ??= presentation?.querySelector<HTMLElement>(selector);
      if (!slot) return;
      controllerForElement<{ selectWorkViewByKey(key: string): void }>(presentation!, "workspace-presentation")!.selectWorkViewByKey(slot.dataset.workspacePaneId!);
    }
    const control = slot && this.control(slot, pane);
    const surface = control ?? slot ?? this.shell.querySelector<HTMLElement>(`${mount} .fixed-shell-agent-pane, ${mount} .workspace-boot`) ?? this.shell.querySelector<HTMLElement>(".fixed-shell-app-main")!;
    this.cancelHandoff();
    this.focusSurface(surface);
    this.set(this.paneOf(document.activeElement));
    if (!control && slot && slot === document.activeElement) {
      this.pendingSlot = slot;
      this.readiness.observe(slot, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class", "contenteditable"] });
    }
  }

  cycle(pane: "agent" | "work", direction: 1 | -1): void {
    const presentation = this.presentation;
    if (!presentation || this.shell.querySelector(hub)) return;
    const slots = [...presentation.querySelectorAll<HTMLElement>(`[data-workspace-pane-role="${pane}"]`)];
    const current = slots.find(slot => slot.classList.contains("is-active"))?.dataset.workspacePaneId;
    const ids = orderedDestinations(slots.map(slot => slot.dataset.workspacePaneId!));
    const next = adjacentDestination(ids, current, direction);
    if (!next) return;
    if (current !== next) {
      const tabs = controllerForElement<{ selectAgentById(id: string): void; selectWorkViewByKey(key: string): void }>(presentation, "workspace-presentation")!;
      if (pane === "agent") tabs.selectAgentById(next);
      else tabs.selectWorkViewByKey(next);
    }
    if (this.desktop) this.focusPane(pane);
  }
}
