import { buttonHtml } from "@agents-in-the-cloud/design-system/button";
import { warningBannerHtml } from "@agents-in-the-cloud/design-system/warning-banner";

export const dictationComposerController = "dictation-composer";

const microphoneIcon = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <rect x="8" y="1.5" width="8" height="14" rx="4" fill="currentColor" stroke="none"/>
  <path d="M5 11.5a7 7 0 0 0 14 0M12 18.5V22M9.5 22h5"/>
</svg>`;

export function renderDictationComposerControl(): string {
  const button = buttonHtml({
    type: "button",
    variant: "secondary",
    content: { kind: "icon-only", iconHtml: microphoneIcon, label: "Hold to talk" },
    attributesHtml: `data-popular-button data-no-mobile-swipe aria-pressed="false" data-state="idle" data-dictation-composer-target="button"
      data-action="pointerdown->dictation-composer#press dictation:hold->dictation-composer#press
        pointerup->dictation-composer#release pointercancel->dictation-composer#interrupt lostpointercapture->dictation-composer#interrupt
        blur@window->dictation-composer#background pagehide@window->dictation-composer#background
        focus@window->dictation-composer#refreshMicrophone pageshow@window->dictation-composer#refreshMicrophone
        visibilitychange@document->dictation-composer#refreshMicrophone agents-in-the-cloud:workspace-pane-visible@document->dictation-composer#refreshMicrophone
        touchend->dictation-composer#suppressTouchDefault:!passive contextmenu->dictation-composer#suppressTouchDefault click->dictation-composer#toggle"`,
  });
  const error = warningBannerHtml({
    message: "Dictation failed",
    role: "alert",
    dismiss: { label: "Dismiss dictation error", buttonAttributesHtml: 'data-action="dictation-composer#cancel"' },
  });
  return `${button}<span class="dictation-feedback" role="status">
    <span class="dictation-meter" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
    <span data-dictation-composer-target="status"></span>
  </span><div class="dictation-error" data-dictation-composer-target="error" hidden>${error}</div>`;
}
