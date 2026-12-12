import { observableWebSocketUrl } from "@agents-in-the-cloud/observable-terminal/client";
import { composerSubmitKey, errorMessage, focusLikelyOpensSoftwareKeyboard, isWorkspacePaneVisible, isTextEntry, notifyInputListeners, setTextInputValue, type WorkspaceClientControllerConstructor } from "@agents-in-the-cloud/shared";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { ComposerMicrophone } from "./microphone.ts";

type DictationState = "idle" | "loading" | "recording" | "finishing" | "error";
const dictationEventSchema = Type.Object({
  type: Type.String(),
  status: Type.Optional(Type.Union([Type.Literal("loading"), Type.Literal("error")])),
  message: Type.Optional(Type.String()),
  delta: Type.Optional(Type.String()),
  transcript: Type.Optional(Type.String()),
  error: Type.Optional(Type.Object({ message: Type.String() })),
});
type DictationEvent = Static<typeof dictationEventSchema>;
const trailingSilenceSeconds = 1;

function composeTranscript(prefix: string, spoken: string, suffix: string) {
  const left = prefix && spoken && !/\s$/.test(prefix) && !/^\s/.test(spoken) ? " " : "";
  const insertion = `${prefix}${left}${spoken}`;
  const right = spoken && suffix && !/\s$/.test(spoken) && !/^[\s,.;:!?)]/.test(suffix) ? " " : "";
  return { text: `${insertion}${right}${suffix}`, caret: insertion.length };
}

export function createDictationComposerController(Controller: WorkspaceClientControllerConstructor) {
  return class DictationComposerController extends Controller {
    static targets = ["button", "meter", "status", "error"];
    static values = { workspaceId: String, workspaceTemplateId: String };

    declare readonly workspaceIdValue: string;
    declare readonly workspaceTemplateIdValue: string;
    declare readonly buttonTarget: HTMLButtonElement;
    declare readonly buttonTargets: HTMLButtonElement[];
    declare readonly meterTargets: HTMLElement[];
    declare readonly statusTargets: HTMLElement[];
    declare readonly errorTargets: HTMLElement[];

    private get input(): HTMLTextAreaElement {
      return this.element.querySelector<HTMLTextAreaElement>(".composer-input")!;
    }

    private get composer(): HTMLElement {
      return this.input.closest<HTMLElement>(".composer")!;
    }

    private state: DictationState = "idle";
    private socket?: WebSocket;
    private pointerId?: number;
    private pendingAudio?: (string | ArrayBuffer)[];
    private audioContext?: AudioContext;
    private readonly microphone = new ComposerMicrophone();
    private dialog?: HTMLDialogElement | null;
    private processor?: ScriptProcessorNode;
    private prefix = "";
    private suffix = "";
    private committed = "";
    private partial = "";
    private submitPending = false;
    private pendingSubmitter?: HTMLButtonElement | HTMLInputElement;

    connect(): void {
      window.addEventListener("keydown", this.keydown);
      document.addEventListener("agents-in-the-cloud:workspace-pane-hidden", this.hidden);
      this.element.addEventListener("agent-composer:closing", this.closing);
      this.element.addEventListener("agent-composer:opening", this.prepareMicrophone);
      this.dialog = this.element.closest("dialog");
      this.dialog?.addEventListener("close", this.closing);
      this.refreshMicrophone();
    }

    disconnect(): void {
      window.removeEventListener("keydown", this.keydown);
      document.removeEventListener("agents-in-the-cloud:workspace-pane-hidden", this.hidden);
      this.element.removeEventListener("agent-composer:closing", this.closing);
      this.element.removeEventListener("agent-composer:opening", this.prepareMicrophone);
      this.dialog?.removeEventListener("close", this.closing);
      this.microphone.release();
      this.closeSession();
      this.submitPending = false;
      this.pendingSubmitter = undefined;
      this.setState("idle", "Dictate");
    }

    private readonly hidden = (): void => {
      setTimeout(() => {
        if (this.element.isConnected && !this.element.closest("dialog[open]") && !isWorkspacePaneVisible(this.element)) this.closing();
      }, 0);
    };

    private readonly prepareMicrophone = (): void => {
      if (document.hidden || !document.hasFocus() || !isWorkspacePaneVisible(this.element)) return;
      void this.microphone.prepare();
    };

    private readonly closing = (): void => {
      this.microphone.release();
      this.stopDictation();
    };

    private stopDictation(): void {
      this.submitPending = false;
      this.pendingSubmitter = undefined;
      if (this.state === "recording") this.finish();
      else if (this.state === "loading") this.cancel();
    }

    private readonly keydown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || this.state === "idle" || this.state === "error") return;
      if (!this.element.closest("dialog[open]") && !isWorkspacePaneVisible(this.element)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        this.cancel();
        return;
      }
      if (!composerSubmitKey(event)) return;
      const target = event.target instanceof Element ? event.target : null;
      const otherEditor = target?.closest("input, textarea, select, [contenteditable='true']");
      if (otherEditor && !this.composer.contains(otherEditor)) return;
      event.preventDefault();
      const form = this.input.form!;
      const submitter = form.querySelector<HTMLButtonElement | HTMLInputElement>('button[type="submit"], button:not([type]), input[type="submit"]');
      form.requestSubmit(submitter ?? undefined);
    };

    submit(event: SubmitEvent): void {
      if (this.state === "idle" || this.state === "error") return;
      if (this.state === "loading") {
        if (!this.input.value.trim()) event.preventDefault();
        this.cancel();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      this.submitPending = true;
      this.pendingSubmitter = event.submitter instanceof HTMLButtonElement || event.submitter instanceof HTMLInputElement
        ? event.submitter
        : undefined;
      if (this.state === "recording") this.finish();
    }

    press(event: PointerEvent | CustomEvent<number>): void {
      if (event instanceof PointerEvent && (!event.isPrimary || event.button !== 0)) return;
      if (document.hidden || this.pointerId !== undefined || this.state === "finishing") return;
      event.preventDefault();
      if (this.state === "recording" || this.state === "loading") {
        this.stopDictation();
        return;
      }
      const pointerId = event instanceof PointerEvent ? event.pointerId : event.detail;
      this.buttonTarget.setPointerCapture(pointerId);
      this.pointerId = pointerId;
      this.start();
    }

    release(event: PointerEvent): void {
      if (event.pointerId !== this.pointerId) return;
      this.stopDictation();
    }

    refreshMicrophone(): void {
      if (document.hidden || !document.hasFocus()) {
        this.background();
      } else if (this.composer.checkVisibility()) {
        this.prepareMicrophone();
      }
    }

    background(): void {
      this.microphone.release();
      if (this.state === "loading" || this.state === "recording") this.stopDictation();
    }

    interrupt(event: Event): void {
      if (this.pointerId === undefined) return;
      if (event instanceof PointerEvent && event.pointerId !== this.pointerId) return;
      this.cancel();
    }

    suppressTouchDefault(event: Event): void {
      event.preventDefault();
    }

    toggle(event: MouseEvent): void {
      if (document.hidden || event.detail !== 0 || this.state === "finishing") return;
      if (this.state === "recording" || this.state === "loading") this.stopDictation();
      else this.start();
    }

    private start(): void {
      const selectionStart = this.input.selectionStart;
      const selectionEnd = this.input.selectionEnd;
      this.prefix = this.input.value.slice(0, selectionStart);
      this.suffix = this.input.value.slice(selectionEnd);
      this.committed = "";
      this.partial = "";
      this.submitPending = false;
      this.pendingSubmitter = undefined;
      this.setState("loading", "Starting mic…");
      const focused = document.activeElement;
      this.element.dispatchEvent(new CustomEvent("dictation-composer:started", { bubbles: true }));
      this.input.blur();
      if (focused instanceof HTMLElement && this.element.contains(focused) && isTextEntry(focused)) focused.blur();
      const query = this.workspaceIdValue ? `?workspaceId=${encodeURIComponent(this.workspaceIdValue)}`
        : this.workspaceTemplateIdValue ? `?workspaceTemplateId=${encodeURIComponent(this.workspaceTemplateIdValue)}` : "";
      const socket = new WebSocket(observableWebSocketUrl(`/dictation/realtime${query}`));
      this.socket = socket;
      this.pendingAudio = [];
      void this.startCapture(socket);
      socket.addEventListener("message", (event) => {
        if (this.socket !== socket) return;
        this.received(Value.Parse(dictationEventSchema, JSON.parse(String(event.data))));
      });
      socket.addEventListener("error", () => {
        if (this.socket === socket) this.fail("Could not connect to dictation");
      });
      socket.addEventListener("close", () => {
        if (this.socket !== socket) return;
        this.fail("Dictation disconnected. Your text is still here.");
      });
    }

    private received(event: DictationEvent): void {
      if (event.type === "agents-in-the-cloud.dictation.status") {
        if (event.status === "loading") {
          if (this.state === "finishing" && event.message) this.setState("finishing", event.message);
        }
        else if (event.status === "error") this.fail(event.message ?? "Dictation failed");
        return;
      }
      if (event.type === "session.created") {
        for (const message of this.pendingAudio!) this.socket!.send(message);
        this.pendingAudio = undefined;
        if (this.state === "finishing") this.setState("finishing", "Transcribing…");
      } else if (event.type.endsWith(".delta")) {
        this.partial += event.delta ?? "";
        this.renderTranscript();
      } else if (event.type.endsWith(".completed")) {
        const transcript = event.transcript ?? this.partial;
        const segment = `${this.committed && transcript ? " " : ""}${transcript}`;
        this.committed += segment;
        this.partial = "";
        this.renderTranscript();
        if (this.state === "finishing") this.dictationFinished();
      } else if (event.type === "error") {
        this.fail(event.error?.message ?? "Dictation failed");
      }
    }

    private async startCapture(socket: WebSocket): Promise<void> {
      try {
        const microphone = await this.microphone.acquire();
        if (!microphone || this.socket !== socket) return;
        const context = new AudioContext();
        this.audioContext = context;
        const source = context.createMediaStreamSource(microphone);
        if (context.state !== "running") await context.resume();
        if (this.socket !== socket) return;
        const processor = context.createScriptProcessor(1024, 1, 1);
        const sink = context.createGain();
        sink.gain.value = 0;
        const meters = this.meterTargets;
        processor.onaudioprocess = (event) => {
          if (this.processor !== processor) return;
          const samples = event.inputBuffer.getChannelData(0);
          const pcm = new Int16Array(samples.length);
          let energy = 0;
          for (let index = 0; index < samples.length; index += 1) {
            const sample = samples[index]!;
            energy += sample * sample;
            pcm[index] = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
          }
          const level = Math.min(1, Math.sqrt(energy / samples.length) * 9);
          for (const meter of meters) meter.style.setProperty("--voice-level", level.toFixed(2));
          this.sendAudio(pcm.buffer);
        };
        source.connect(processor);
        processor.connect(sink);
        sink.connect(context.destination);
        this.processor = processor;
        this.sendAudio(JSON.stringify({
          type: "session.update",
          session: { sample_rate: context.sampleRate, language: "auto", automatic_punctuation: true },
        }));
        this.setState("recording", this.pointerId === undefined ? "Listening…" : "Release to transcribe");
      } catch (error) {
        if (this.socket === socket) this.fail(errorMessage(error));
      }
    }

    private sendAudio(message: string | ArrayBuffer): void {
      if (this.pendingAudio) this.pendingAudio.push(message);
      else this.socket!.send(message);
    }

    private finish(): void {
      this.pointerId = undefined;
      this.setState("finishing", "Transcribing…");
      const { sampleRate } = this.audioContext!;
      this.stopCapture();
      this.sendAudio(new Int16Array(Math.round(sampleRate * trailingSilenceSeconds)).buffer);
      this.sendAudio(JSON.stringify({ type: "input_audio_buffer.commit" }));
    }

    private dictationFinished(): void {
      this.closeSession();
      this.setState("idle", "Dictate");
      if (!this.submitPending) {
        this.focusAfterDictation();
        return;
      }
      this.submitPending = false;
      const submitter = this.pendingSubmitter;
      this.pendingSubmitter = undefined;
      if (submitter) submitter.form!.requestSubmit(submitter);
      else this.input.form!.requestSubmit();
    }

    private focusAfterDictation(): void {
      if (focusLikelyOpensSoftwareKeyboard() || !this.input.checkVisibility()) return;
      if (!this.element.closest("dialog[open]") && !isWorkspacePaneVisible(this.element)) return;
      this.input.focus({ preventScroll: true });
      const { caret } = this.transcript();
      this.input.setSelectionRange(caret, caret);
    }

    private transcript() {
      return composeTranscript(this.prefix, `${this.committed}${this.partial}`, this.suffix);
    }

    private stopCapture(): void {
      if (this.processor) this.processor.onaudioprocess = null;
      if (this.audioContext && this.audioContext.state !== "closed") void this.audioContext.close();
      this.audioContext = undefined;
      this.processor = undefined;
      for (const meter of this.meterTargets) meter.style.removeProperty("--voice-level");
    }

    private renderTranscript(): void {
      if (!this.committed && !this.partial) return;
      setTextInputValue(this.input, this.transcript().text);
      this.input.scrollTop = this.input.scrollHeight;
    }

    cancel(): void {
      this.closeSession();
      this.submitPending = false;
      this.pendingSubmitter = undefined;
      this.setState("idle", "Dictate");
      this.focusAfterDictation();
    }

    private closeSession(): void {
      this.stopCapture();
      this.socket?.close();
      this.socket = undefined;
      this.pendingAudio = undefined;
      this.pointerId = undefined;
    }

    private fail(message: string): void {
      this.closeSession();
      this.submitPending = false;
      this.pendingSubmitter = undefined;
      this.setState("error", message);
    }

    private setState(state: DictationState, label: string): void {
      const working = state === "loading" || state === "finishing";
      this.state = state;
      const actionLabel = state === "recording" ? (this.pointerId === undefined ? "Done" : "Release to transcribe")
        : state === "loading" ? "Cancel"
        : state === "finishing" ? "Transcribing…" : "Hold to talk";
      for (const button of this.buttonTargets) {
        button.dataset.state = state;
        button.disabled = state === "finishing";
        button.ariaBusy = working ? "true" : "false";
        button.ariaPressed = state === "recording" || state === "finishing" ? "true" : "false";
        button.title = actionLabel;
        button.setAttribute("aria-label", actionLabel);
      }
      for (const status of this.statusTargets) status.textContent = label;
      for (const error of this.errorTargets) {
        error.hidden = state !== "error";
        if (state === "error") error.querySelector("p")!.textContent = label;
      }
      const dictating = state === "loading" || state === "recording" || state === "finishing";
      const dictationStateChanged = this.composer.hasAttribute("data-dictating") !== dictating;
      this.composer.toggleAttribute("data-dictating", dictating);
      this.input.readOnly = dictating;
      this.input.inert = dictating;
      if (dictationStateChanged) notifyInputListeners(this.input);
    }
  };
}
