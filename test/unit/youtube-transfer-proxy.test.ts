import { connect, createServer } from "node:net";
import { expect, it } from "vitest";
import { createYouTubeTransferProxy } from "../../src/server/adapters/youtube-transfer-proxy.js";

it("closes the transfer when incoming bytes exceed the shared cap", async () => {
  const upstream = createServer(socket => socket.end(Buffer.alloc(32_768)));
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address() as { port: number };
  const proxy = await createYouTubeTransferProxy({ maxBytes: 1024, signal: new AbortController().signal,
    resolveTarget: async () => ({ address: "127.0.0.1", port: address.port }) });
  try {
    const endpoint = new URL(proxy.url);
    await new Promise<void>((resolve, reject) => {
      const client = connect(Number(endpoint.port), endpoint.hostname, () => client.write("CONNECT www.youtube.com:443 HTTP/1.1\r\nHost: www.youtube.com:443\r\n\r\n"));
      client.on("data", () => {}); client.on("error", reject); client.on("close", () => resolve());
    });
    expect(proxy.exceeded()).toBe(true);
    expect(proxy.incomingBytes()).toBeGreaterThan(1024);
  } finally { await proxy.close(); await new Promise<void>(resolve => upstream.close(() => resolve())); }
});
it("rejects arbitrary targets before opening an upstream connection", async () => {
  const proxy = await createYouTubeTransferProxy({ maxBytes: 1024, signal: new AbortController().signal });
  try {
    const u = new URL(proxy.url);
    const response = await new Promise<string>((resolve, reject) => {
      const c = connect(Number(u.port), u.hostname, () => c.write("CONNECT localhost:443 HTTP/1.1\r\nHost: localhost:443\r\n\r\n"));
      let text = ""; c.on("data", b => { text += b; }); c.on("end", () => resolve(text)); c.on("error", reject);
    });
    expect(response).toContain("403"); expect(proxy.incomingBytes()).toBe(0);
  } finally { await proxy.close(); }
});
it.each([false, true])("closes on abort while DNS pending or tunnel established (%s)", async established => {
  const controller = new AbortController();
  let release!: (value: { address: string; port: number }) => void;
  let arrived!: () => void;
  const resolving = new Promise<void>(resolve => { arrived = resolve; });
  const upstream = createServer(socket => socket.on("error", () => {}));
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const target = { address: "127.0.0.1", port: (upstream.address() as { port: number }).port };
  const proxy = await createYouTubeTransferProxy({ maxBytes: 1024, signal: controller.signal,
    resolveTarget: async () => { arrived(); return established ? target : new Promise(resolve => { release = resolve; }); } });
  const u = new URL(proxy.url);
  const client = connect(Number(u.port), u.hostname, () => client.write("CONNECT www.youtube.com:443 HTTP/1.1\r\nHost: www.youtube.com:443\r\n\r\n"));
  client.on("error", () => {});
  const ended = new Promise<void>(resolve => client.on("close", () => resolve()));
  try {
    await resolving;
    if (established) await new Promise<void>(resolve => client.once("data", () => resolve()));
    controller.abort();
    if (!established) release(target);
    await ended;
    expect(client.destroyed).toBe(true);
    expect(proxy.incomingBytes()).toBe(0);
  } finally { client.destroy(); await proxy.close(); await new Promise<void>(resolve => upstream.close(() => resolve())); }
});
