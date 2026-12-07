import { request } from "node:http";
import { Readable } from "node:stream";

export function postUpload(url: URL, headers: Record<string, string | number>, chunks?: Iterable<Uint8Array> | AsyncIterable<Uint8Array>) {
  return new Promise<{ status?: number; body: string }>((resolve, reject) => {
    const upload = request(url, { method: "POST", headers, signal: AbortSignal.timeout(15_000) }, async response => {
      try { resolve({ status: response.statusCode, body: Buffer.concat(await Array.fromAsync(response)).toString() }); }
      catch (error) { reject(error); }
      finally { upload.destroy(); }
    });
    upload.on("error", reject);
    if (chunks) Readable.from(chunks).pipe(upload);
    else upload.flushHeaders();
  });
}

export function* uploadBytes(bytes: number) {
  const chunk = Buffer.alloc(1024 * 1024);
  for (let offset = 0; offset < bytes; offset += chunk.length) yield chunk.subarray(0, bytes - offset);
}
