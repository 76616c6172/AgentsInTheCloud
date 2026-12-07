import { expect, test } from "bun:test";
import { request } from "node:http";
import { MAX_ATTACHMENT_REQUEST_BODY_BYTES } from "../../../packages/shared/src/attachment-limits.ts";
import { localTarget, startLocalIngress } from "./local-ingress.ts";

test("local host routing exposes only app, diagnostics, and preview listener range", () => {
  expect(localTarget("agents-in-the-cloud.localhost:55123", 3000)).toBe(3000);
  expect(localTarget("agents-in-the-cloud.localhost:55123", 3001)).toBe(3001);
  expect(localTarget("system.agents-in-the-cloud.localhost:55123", 3000)).toBe(3001);
  expect(localTarget("p41001.agents-in-the-cloud.localhost:55123", 3000)).toBe(41001);
  for (const host of ["localhost", "p2375.agents-in-the-cloud.localhost", "p42000.agents-in-the-cloud.localhost", "p41001.agents-in-the-cloud.localhost.evil.com", "evil.com"]) expect(localTarget(host, 3000)).toBeUndefined();
});

test("the ingress body cap admits a 10 GiB multipart request but rejects anything larger", async () => {
  const proxy = startLocalIngress(() => 0, 0);
  const probe = (length: number) => new Promise<number | undefined>((resolve, reject) => {
    const req = request(proxy.url, { method: "POST", headers: { host: "unknown", "content-length": length } }, response => {
      resolve(response.statusCode);
      req.destroy();
    });
    req.on("error", reject);
    req.flushHeaders();
  });
  try {
    expect(await probe(MAX_ATTACHMENT_REQUEST_BODY_BYTES)).toBe(404);
    expect(await probe(MAX_ATTACHMENT_REQUEST_BODY_BYTES + 1)).toBe(413);
  } finally { proxy.stop(true); }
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
