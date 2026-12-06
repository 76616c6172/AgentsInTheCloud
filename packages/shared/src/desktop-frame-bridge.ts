import type { DesktopFrameMessage, DesktopHotkeyIntent } from "./desktop-hotkeys.ts";

export const desktopHotkeys = [
  { binding: "Control+Digit1", label: "Focus sidebar", intent: { type: "focus-pane", pane: "sidebar" } },
  { binding: "Control+Digit2", label: "Focus agent pane", intent: { type: "focus-pane", pane: "agent" } },
  { binding: "Control+Digit3", label: "Focus work pane", intent: { type: "focus-pane", pane: "work" } },
  { binding: "Control+Tab", alias: "Control+Shift+BracketRight", label: "Next tab in focused pane", intent: { type: "cycle-pane-tab", direction: 1 } },
  { binding: "Control+Shift+Tab", alias: "Control+Shift+BracketLeft", label: "Previous tab in focused pane", intent: { type: "cycle-pane-tab", direction: -1 } },
] satisfies { binding: string; alias?: string; label: string; intent: DesktopHotkeyIntent }[];

type HotkeyEvent = Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "code" | "key" | "repeat" | "isComposing" | "getModifierState">;

export function matchDesktopHotkey(event: HotkeyEvent): DesktopHotkeyIntent | null {
  if (!event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing || event.getModifierState("AltGraph")) return null;
  const code = event.code || (/^[1-3]$/.test(event.key) ? `Digit${event.key}` : event.key);
  const binding = `Control+${event.shiftKey ? "Shift+" : ""}${code}`;
  return desktopHotkeys.find(hotkey => hotkey.binding === binding || (event.code && hotkey.alias === binding))?.intent ?? null;
}

export class DesktopChordCapture {
  readonly suppressedCodes = new Set<string>();

  capture(event: HotkeyEvent & Pick<KeyboardEvent, "type" | "preventDefault" | "stopImmediatePropagation">, enabled: boolean, run: (intent: DesktopHotkeyIntent) => void): boolean {
    const code = event.code || event.key;
    const down = event.type === "keydown";
    const intent = enabled && down ? matchDesktopHotkey(event) : null;
    if (down && !event.repeat) this.suppressedCodes.delete(code);
    if (!intent && !this.suppressedCodes.has(code)) return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (intent) {
      this.suppressedCodes.add(code);
      run(intent);
    } else if (!down) this.suppressedCodes.delete(code);
    return true;
  }
}

export const desktopFrameMode = "agents-in-the-cloud:desktop-frame-mode";

export function installDesktopFrameBridge(
  send: (message: DesktopFrameMessage) => void = message => parent.postMessage(message, "*"),
): () => void {
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  const chords = new DesktopChordCapture();
  let enabled = false;
  window.addEventListener("message", event => {
    if (event.source !== parent || parent === window) return;
    if (event.data?.kind === desktopFrameMode) enabled = event.data.enabled === true;
    if (enabled && event.data?.kind === "agents-in-the-cloud:focus-surface" && document.hasFocus()) {
      for (const code of event.data.suppressedCodes) chords.suppressedCodes.add(code);
    }
  }, options);
  const key = (event: KeyboardEvent) => chords.capture(event, enabled && !document.querySelector("dialog[open]"), intent => {
    send({ kind: "agents-in-the-cloud:desktop-hotkey", intent, code: event.code || event.key });
  });
  const focus = () => { if (enabled) send({ kind: "agents-in-the-cloud:desktop-pane-focus" }); };
  window.addEventListener("keydown", key, options);
  window.addEventListener("keyup", key, options);
  window.addEventListener("blur", () => chords.suppressedCodes.clear(), { signal: listeners.signal });
  window.addEventListener("pointerdown", focus, options);
  window.addEventListener("focusin", focus, options);
  return () => listeners.abort();
}
