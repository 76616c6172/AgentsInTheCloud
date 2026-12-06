import { installDesktopFrameBridge } from "@agents-in-the-cloud/shared/desktop-frame-bridge";

installDesktopFrameBridge(data => document.dispatchEvent(new MessageEvent("inline-content:desktop-message", { data })));
