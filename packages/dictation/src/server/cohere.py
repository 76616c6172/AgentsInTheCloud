import argparse
import asyncio
import hashlib
import json
import os
from dataclasses import dataclass, replace
from pathlib import Path
from urllib.request import urlopen

import numpy as np
import soxr
from pysilero_vad import SileroVoiceActivityDetector
from transcribe_cpp import Model
from websockets.asyncio.server import serve

RATE = 16000
WINDOW = 512


@dataclass
class Draft:
    text: str
    words: tuple


class Recording:
    def __init__(self, rate, run, full):
        self.full = full
        self.rate = rate
        self.resampler = soxr.ResampleStream(rate, RATE, 1, quality="MQ")
        self.vad = SileroVoiceActivityDetector()
        self.run = run
        self.pcm = bytearray()
        self.samples = 0
        self.checked = 0
        self.start = 0
        self.last_speech = 0
        self.parts = []
        self.draft = None
        self.next_draft = 4 * RATE

    async def feed(self, packet, final=False):
        if len(packet) == 2 * self.rate and not any(packet):
            return
        raw = np.frombuffer(packet, "<i2").astype("f") / 32768
        self.pcm.extend(self.resampler.resample_chunk(raw, last=final).tobytes())
        self.samples = len(self.pcm) // 4
        while self.checked + WINDOW <= self.samples:
            frame = np.frombuffer(self.pcm, dtype="f", count=WINDOW, offset=self.checked * 4)
            pcm16 = np.clip(frame * 32768, -32768, 32767).astype("<i2")
            self.checked += WINDOW
            if self.vad(pcm16.tobytes()) > 0.45:
                self.last_speech = self.checked
            del frame
        if final:
            return
        length = self.checked - self.start
        quiet = self.checked - self.last_speech

        pause = RATE if self.full else (12 if length >= 5 * RATE else 22) * WINDOW
        if self.last_speech > self.start and quiet >= pause:
            await self.save(self.checked)
            self.start = self.checked - 3 * WINDOW
            self.draft = None
            self.next_draft = self.start + 4 * RATE
        elif self.last_speech > self.start and self.checked >= self.next_draft and quiet < 4 * WINDOW:
            self.draft = await self.extend(self.checked, True)
            self.next_draft = self.checked + 3 * RATE

    def audio(self, begin, end):
        return bytes(self.pcm[4 * begin : 4 * end])

    async def extend(self, end, timed):
        if self.draft and len(self.draft.words) >= 5:
            offset = self.draft.words[-4].t0_ms - 80
            if offset > 0:
                begin = self.start + offset * RATE // 1000
                tail = await self.run(self.audio(begin, end), True)
                joined = stitch(self.draft, tail, offset)
                if joined is not None:
                    return joined
        result = await self.run(self.audio(self.start, end), timed)
        return Draft(result.text.strip(), result.words)

    async def save(self, end):
        result = await self.extend(end, False)
        self.parts.append(result.text)

    async def finish(self):
        await self.feed(b"", final=True)
        if self.samples > self.start and (self.last_speech > self.start or self.has_tail()):
            await self.save(self.samples)
        return " ".join(filter(None, self.parts))

    def has_tail(self):
        pcm = np.frombuffer(self.pcm, dtype="f")
        if self.start == 0:
            return np.any(pcm)
        tail = pcm[self.start + 3 * WINDOW :]
        if not len(tail):
            return False
        floor = np.max(np.abs(pcm[self.start : self.start + 3 * WINDOW]))
        return np.max(np.abs(tail)) > 3 * floor


def stitch(prefix, tail, offset_ms):
    left, right = prefix.words, tail.words
    a, b = prefix.text.split(), tail.text.split()
    if len(a) != len(left) or len(b) != len(right):
        return None

    def key(token):
        return "".join(c for c in token.casefold() if c.isalnum())

    matches = []
    for i in range(len(a) - 1):
        if left[i].t0_ms < offset_ms + 40:
            continue
        for j in range(len(b) - 1):
            if all(
                abs(left[i + k].t0_ms - right[j + k].t0_ms - offset_ms) < 120
                and key(a[i + k])
                and key(a[i + k]) == key(b[j + k])
                for k in (0, 1)
            ):
                matches.append((i, j))
    if not matches or len({i - j for i, j in matches}) != 1:
        return None
    i, j = matches[0]
    text = " ".join(a[: i + 1] + b[j + 1 :])
    shifted = tuple(replace(w, t0_ms=w.t0_ms + offset_ms, t1_ms=w.t1_ms + offset_ms) for w in right[j + 1 :])
    return Draft(text, tuple(left[: i + 1]) + shifted)


async def serve_model(session, model_name, port, full):
    lock = asyncio.Lock()

    async def run(pcm, timed):
        async with lock:
            return await asyncio.to_thread(
                session.run, pcm, timestamps="word" if timed else "none", transcript_style="clean"
            )

    def ready(ws, request):
        if request.path == "/ready":
            return ws.respond(200, "ready\n")
        if request.path != "/v1/realtime":
            return ws.respond(404, "not found\n")

    async def handle(ws):
        await ws.send(json.dumps({"type": "session.created", "session": {"model": model_name}}))
        recording = None
        async for msg in ws:
            if isinstance(msg, bytes):
                if not recording or len(msg) % 2 or recording.samples >= 300 * RATE:
                    await ws.send(
                        json.dumps(
                            {
                                "type": "error",
                                "error": {"message": "Expected mono PCM16, up to five minutes."},
                            }
                        )
                    )
                    return
                await recording.feed(msg)
                continue
            event = json.loads(msg)
            if event["type"] == "session.update":
                rate = event["session"]["sample_rate"]
                if not isinstance(rate, int) or not 8000 <= rate <= 192000 or recording:
                    raise ValueError("Invalid sample rate or repeated session update")
                recording = Recording(rate, run, full)
            elif event["type"] == "input_audio_buffer.commit":
                text = await recording.finish() if recording else ""
                await ws.send(
                    json.dumps(
                        {"type": "conversation.item.input_audio_transcription.completed", "transcript": text}
                    )
                )
                return

    await run(bytes(64000), False)
    async with serve(
        handle,
        "127.0.0.1",
        port,
        process_request=ready,
        origins=[None, f"http://localhost:{port}", f"http://127.0.0.1:{port}"],
        compression=None,
    ):
        await asyncio.Future()


def ensure_model(path, url, sha256):
    if path.exists():
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_suffix(path.suffix + ".partial")
    digest = hashlib.sha256()
    with urlopen(url, timeout=60) as response, partial.open("wb") as output:
        while chunk := response.read(1024 * 1024):
            digest.update(chunk)
            output.write(chunk)
    if digest.hexdigest() != sha256:
        partial.unlink()
        raise ValueError("Cohere Transcribe model checksum mismatch")
    partial.replace(path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--url", required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--full", action="store_true")
    args = parser.parse_args()
    ensure_model(args.model, args.url, args.sha256)
    threads = min(6, len(os.sched_getaffinity(0)))
    with Model(args.model, backend="cpu") as model, model.session(n_threads=threads) as session:
        asyncio.run(serve_model(session, args.model.stem, args.port, args.full))
