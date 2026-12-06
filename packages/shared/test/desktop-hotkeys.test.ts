import type { JsonValue } from "@agents-in-the-cloud/core";
import { expect, test } from "bun:test";
import { DesktopChordCapture, isDesktopFrameMessage, matchDesktopHotkey, parseDesktopFrameMessage, type DesktopFrameMessage } from "../src/desktop-hotkeys.ts";

const key = { code: "Digit1", key: "&", ctrlKey: true, shiftKey: false, metaKey: false, altKey: false, isComposing: false, repeat: false, getModifierState: () => false };

test("physical digits take precedence over layout; missing codes use the logical key", () => {
  for (const [index, pane] of (["sidebar", "agent", "work"] as const).entries()) {
    expect(matchDesktopHotkey({ ...key, code: `Digit${index + 1}` })).toEqual({ type: "focus-pane", pane });
    expect(matchDesktopHotkey({ ...key, code: "", key: String(index + 1) })).toEqual({ type: "focus-pane", pane });
  }
  expect(matchDesktopHotkey({ ...key, code: "Numpad1", key: "1" })).toBeNull();
  for (const shiftKey of [true, false]) expect(matchDesktopHotkey({ ...key, code: "Tab", shiftKey })).toEqual({ type: "cycle-pane-tab", direction: shiftKey ? -1 : 1 });
});

test("cycle aliases use physical brackets and exact modifiers", () => {
  for (const [code, direction] of [["BracketLeft", -1], ["BracketRight", 1]] as const) {
    const chord = { ...key, code, shiftKey: true };
    expect(matchDesktopHotkey(chord)).toEqual({ type: "cycle-pane-tab", direction });
    for (const change of [{ ctrlKey: false }, { shiftKey: false }, { metaKey: true }, { altKey: true }]) expect(matchDesktopHotkey({ ...chord, ...change })).toBeNull();
  }
});

test("a held chord runs once and consumes its release after focus or modifiers change", () => {
  const source = new DesktopChordCapture();
  const target = new DesktopChordCapture();
  let intents = 0;
  let canceled = 0;
  const down = { ...key, type: "keydown", preventDefault: () => canceled++, stopImmediatePropagation() {} };
  const run = () => { intents++; };
  expect(source.capture(down, true, run)).toBe(true);
  for (const code of source.suppressedCodes) target.suppressedCodes.add(code);
  source.suppressedCodes.clear();
  expect(target.capture({ ...down, repeat: true }, true, run)).toBe(true);
  expect(target.capture({ ...down, repeat: true, ctrlKey: false }, true, run)).toBe(true);
  expect(target.capture({ ...down, type: "keyup", ctrlKey: false }, false, run)).toBe(true);
  expect(target.capture({ ...down, ctrlKey: false }, true, run)).toBe(false);
  expect([intents, canceled]).toEqual([1, 4]);
});

test("only deliberate, exact chords match", () => {
  for (const change of [{ repeat: true }, { ctrlKey: false }, { isComposing: true }, { shiftKey: true }, { metaKey: true }, { altKey: true }, { getModifierState: (modifier: string) => modifier === "AltGraph" }]) {
    expect(matchDesktopHotkey({ ...key, ...change })).toBeNull();
  }
});

test("only complete protocol messages cross the frame boundary", () => {
  const kind = "agents-in-the-cloud:desktop-hotkey";
  const focus: DesktopFrameMessage = { kind: "agents-in-the-cloud:desktop-pane-focus" };
  const valid: DesktopFrameMessage[] = [focus, { kind, code: "Digit3", intent: { type: "focus-pane", pane: "work" } }, { kind, code: "BracketLeft", intent: { type: "cycle-pane-tab", direction: -1 } }];
  for (const data of valid) {
    expect(isDesktopFrameMessage(data)).toBe(true);
    expect(parseDesktopFrameMessage(data)).toEqual(data);
  }
  const invalid: JsonValue[] = [
    null, [], kind, { kind }, { ...focus, extra: true },
    { kind, code: "KeyA", intent: { type: "focus-pane", pane: "sidebar" } },
    { kind, code: "Digit1", intent: { type: "focus-pane", pane: "body" } },
    { kind, code: "Tab", intent: { type: "cycle-pane-tab", direction: 0 } },
    { kind, code: "Digit1", intent: { type: "focus-pane", pane: "sidebar", direction: 1 } },
  ];
  for (const data of invalid) {
    expect(isDesktopFrameMessage(data)).toBe(false);
    expect(parseDesktopFrameMessage(data)).toBeNull();
  }
});
