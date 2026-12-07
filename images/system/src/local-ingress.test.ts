import { expect, spyOn, test } from "bun:test";
import { DEFAULT_MAX_REQUEST_BODY_BYTES, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_REQUEST_BODY_BYTES } from "../../../packages/shared/src/attachment-limits.ts";
import { postUpload, uploadBytes } from "../../../packages/shared/test-support/http-upload.ts";
import { localTarget, startLocalIngress } from "./local-ingress.ts";

test("local host routing exposes only app, diagnostics, and preview listener range", () => {
  expect(localTarget("agents-in-the-cloud.localhost:55123", 3000)).toBe(3000);
  expect(localTarget("agents-in-the-cloud.localhost:55123", 3001)).toBe(3001);
  expect(localTarget("system.agents-in-the-cloud.localhost:55123", 3000)).toBe(3001);
  expect(localTarget("p41001.agents-in-the-cloud.localhost:55123", 3000)).toBe(41001);
  for (const host of ["localhost", "p2375.agents-in-the-cloud.localhost", "p42000.agents-in-the-cloud.localhost", "p41001.agents-in-the-cloud.localhost.evil.com", "evil.com"]) expect(localTarget(host, 3000)).toBeUndefined();
});

test("only the app's attachment POST gets the large body and upstream timeout allowances", async () => {
  let forwarded = 0;
  const backend = Bun.serve({ hostname: "127.0.0.1", port: 0, maxRequestBodySize: MAX_ATTACHMENT_REQUEST_BODY_BYTES,
    async fetch(request) {
      forwarded++;
      let size = 0;
      for await (const chunk of request.body!) size += chunk.byteLength;
      return new Response(String(size));
    },
  });
  const proxy = startLocalIngress(() => backend.port!, 0);
  const host = "agents-in-the-cloud.localhost";
  const attachment = new URL("/agent-attachment-drafts/test-draft/attachments", proxy.url);
  const upstream = spyOn(globalThis, "fetch");
  try {
    const large = DEFAULT_MAX_REQUEST_BODY_BYTES + 1;
    for (const url of [proxy.url, new URL("/agent-attachment-drafts/%2Fescape/attachments", proxy.url), new URL(`${attachment.pathname}/delete`, proxy.url)]) {
      expect((await postUpload(url, { host, "content-length": large })).status).toBe(413);
    }
    for (const host of ["system.agents-in-the-cloud.localhost", "p41001.agents-in-the-cloud.localhost"]) {
      expect((await postUpload(attachment, { host, "content-length": large })).status).toBe(413);
    }
    expect((await postUpload(attachment, { host, "content-length": MAX_ATTACHMENT_BYTES + 1 })).status).toBe(413);
    expect((await postUpload(attachment, { host, "content-length": MAX_ATTACHMENT_REQUEST_BODY_BYTES + 1, "content-type": "multipart/form-data; boundary=x" })).status).toBe(413);
    expect(forwarded).toBe(0);
    expect((await postUpload(proxy.url, { host, "transfer-encoding": "chunked" }, uploadBytes(large))).status).toBe(413);
    expect(await postUpload(proxy.url, { host, "transfer-encoding": "chunked" }, uploadBytes(32))).toEqual({ status: 200, body: "32" });
    expect(upstream.mock.calls.at(-1)?.[1]?.timeout).toBeUndefined();
    expect(await postUpload(attachment, { host, "content-length": large }, uploadBytes(large))).toEqual({ status: 200, body: String(large) });
    expect(upstream.mock.calls.at(-1)?.[1]?.timeout).toBe(false);
  } finally { upstream.mockRestore(); proxy.stop(true); backend.stop(true); }
});

test("a preview receives the first 64 KiB of a chunked POST before client EOF", async () => {
  const half = Buffer.alloc(64 * 1024);
  const received = Promise.withResolvers<void>();
  let bytes = 0;
  const preview = Bun.serve({ hostname: "127.0.0.1", port: 41991, async fetch(request) {
    for await (const chunk of request.body!) {
      bytes += chunk.byteLength;
      if (bytes === half.length) received.resolve();
    }
    return new Response(String(bytes));
  } });
  const proxy = startLocalIngress(() => 3000, 0);
  let beforeEOF = 0;
  async function* chunks() {
    yield half;
    await Promise.race([received.promise, Bun.sleep(2000)]);
    beforeEOF = bytes;
    yield half;
  }
  try {
    const headers = { host: `p${preview.port}.agents-in-the-cloud.localhost`, "transfer-encoding": "chunked" };
    expect(await postUpload(proxy.url, headers, chunks())).toEqual({ status: 200, body: "131072" });
    expect(beforeEOF).toBe(half.length);
  } finally { proxy.stop(true); preview.stop(true); }
});

test("local routing preserves HTTP cookies and WebSocket traffic", async () => {
  const backend = Bun.serve({ hostname: "127.0.0.1", port: 0,
    fetch(request, server) {
      if (server.upgrade(request)) return;
      return new Response(request.headers.get("host"), { headers: { "set-cookie": "preview=1; SameSite=Lax" } });
    }, websocket: { message(socket, message) { socket.send(message); } },
  });
  const proxy = startLocalIngress(() => backend.port!, 0);
  const address = { port: proxy.port };
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/`, { headers: { host: `agents-in-the-cloud.localhost:${address.port}` } });
    expect(await response.text()).toBe(`agents-in-the-cloud.localhost:${address.port}`);
    expect(response.headers.get("set-cookie")).toBe("preview=1; SameSite=Lax");
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${address.port}/`, { headers: { host: `agents-in-the-cloud.localhost:${address.port}` } });
      socket.onopen = () => socket.send("hello");
      socket.onmessage = event => { expect(event.data).toBe("hello"); socket.close(); resolve(); };
      socket.onerror = reject;
    });
  } finally { proxy.stop(true); backend.stop(true); }
});
