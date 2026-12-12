export class ComposerMicrophone {
  private stream?: MediaStream;
  private pending?: Promise<MediaStream | undefined>;
  private generation = 0;

  async prepare(): Promise<void> {
    if (this.stream?.active || this.pending || !navigator.permissions) return;
    const generation = this.generation;
    try {
      const permission = await navigator.permissions.query({ name: "microphone" });
      if (permission.state === "granted" && generation === this.generation) await this.acquire();
    } catch (error) {
      if (error instanceof TypeError || error instanceof DOMException) {
        console.warn("Could not prepare the microphone", error);
        return;
      }
      throw error;
    }
  }

  async acquire(): Promise<MediaStream | undefined> {
    if (this.stream?.active) return this.stream;
    if (this.pending) return this.pending;
    const generation = this.generation;
    this.pending = navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    }).then((stream) => {
      if (generation !== this.generation) {
        for (const track of stream.getTracks()) track.stop();
        return undefined;
      }
      this.stream = stream;
      return stream;
    }).finally(() => {
      if (generation === this.generation) this.pending = undefined;
    });
    return this.pending;
  }

  release(): void {
    this.generation++;
    this.pending = undefined;
    if (!this.stream) return;
    for (const track of this.stream.getTracks()) track.stop();
    this.stream = undefined;
  }
}
