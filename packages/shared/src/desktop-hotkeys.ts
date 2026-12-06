import type { JsonValue } from "@agents-in-the-cloud/core";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

const strict = { additionalProperties: false };
const pane = Type.Union([Type.Literal("sidebar"), Type.Literal("agent"), Type.Literal("work")]);
const intent = Type.Union([
  Type.Object({ type: Type.Literal("focus-pane"), pane }, strict),
  Type.Object({ type: Type.Literal("cycle-pane-tab"), direction: Type.Union([Type.Literal(1), Type.Literal(-1)]) }, strict),
]);
const frameMessage = Type.Union([
  Type.Object({ kind: Type.Literal("agents-in-the-cloud:desktop-hotkey"), code: Type.String({ pattern: "^(Digit[1-3]|[1-3]|Tab|BracketLeft|BracketRight)$" }), intent }, strict),
  Type.Object({ kind: Type.Literal("agents-in-the-cloud:desktop-pane-focus") }, strict),
]);
export type DesktopPane = Static<typeof pane>;
export type DesktopHotkeyIntent = Static<typeof intent>;
export type DesktopFrameMessage = Static<typeof frameMessage>;
export type DesktopParentMessage = { kind: "agents-in-the-cloud:focus-surface"; suppressedCodes: string[] };

export function isDesktopFrameMessage(data: unknown): data is DesktopFrameMessage {
  return Value.Check(frameMessage, data);
}

export function parseDesktopFrameMessage(data: JsonValue): DesktopFrameMessage | null {
  return isDesktopFrameMessage(data) ? data : null;
}

export * from "./desktop-frame-bridge.ts";
