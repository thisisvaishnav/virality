import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";

function publicV4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 ||
    a === 172 && b >= 16 && b <= 31 || a === 192 || a === 100 && b >= 64 && b <= 127 ||
    a === 198 && (b === 18 || b === 19 || b === 51) || a === 203 && b === 0);
}
async function resolveTarget(host: string, port: number) {
  if (port !== 443 || !["youtube.com", "googlevideo.com", "ytimg.com", "youtubei.googleapis.com"].some(
    domain => host === domain || host.endsWith(`.${domain}`))) throw new Error("Unapproved media destination.");
  const addresses = await lookup(host, { family: 4, all: true });
  if (!addresses.length || addresses.some(item => !publicV4(item.address))) throw new Error("Unapproved media address.");
  return { address: addresses[0]!.address, port };
}

/** Loopback CONNECT tunnel: counts encrypted incoming bytes without decrypting TLS. */
export async function createYouTubeTransferProxy(options: {
  maxBytes: number; signal: AbortSignal;
  /** Server-only dependency injection for deterministic socket tests. */
  resolveTarget?: (host: string, port: number) => Promise<{ address: string; port: number }>;
}) {
  options.signal.throwIfAborted();
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) throw new Error("Invalid transfer budget.");
  let bytes = 0; let over = false; let closed = false; let active = 0;
  const sockets = new Set<Duplex>();
  const server = createServer({ maxHeaderSize: 4096 }, (_request, response) => { response.writeHead(403); response.end(); });
  server.headersTimeout = 5000; server.requestTimeout = 10_000;
  const stop = () => { closed = true; for (const socket of sockets) socket.destroy(); server.close(); };
  server.on("connection", socket => { sockets.add(socket); socket.on("error", () => {}); socket.on("close", () => sockets.delete(socket)); });
  server.on("connect", (request, client, head) => {
    client.on("error", () => {});
    if (closed || active >= 8) { client.end("HTTP/1.1 503 Busy\r\nConnection: close\r\n\r\n"); return; }
    const target = request.url?.match(/^([a-z0-9.-]+):([0-9]+)$/u);
    if (!target) { client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return; }
    active++;
    void (async () => {
      let upstream: Socket | undefined;
      try {
        const destination = await (options.resolveTarget ?? resolveTarget)(target[1]!, Number(target[2]));
        if (closed || client.destroyed) return;
        upstream = connect(destination.port, destination.address);
        sockets.add(upstream); const remote = upstream;
        remote.setTimeout(15_000, () => remote.destroy());
        remote.on("error", () => client.destroy());
        remote.on("close", () => { sockets.delete(remote); client.destroy(); });
        client.on("close", () => remote.destroy());
        remote.on("connect", () => {
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length) remote.write(head);
          client.pipe(remote);
        });
        remote.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > options.maxBytes) { over = true; stop(); return; }
          if (!client.write(chunk)) remote.pause();
        });
        client.on("drain", () => remote.resume());
        await new Promise<void>(resolve => remote.once("close", () => resolve()));
      } catch { if (!client.destroyed) client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); }
      finally { active--; upstream?.destroy(); }
    })();
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") { stop(); throw new Error("Media transfer meter unavailable."); }
  options.signal.addEventListener("abort", stop, { once: true });
  if (options.signal.aborted) stop();
  return { url: `http://127.0.0.1:${address.port}`, incomingBytes: () => bytes, exceeded: () => over,
    async close() { options.signal.removeEventListener("abort", stop); stop(); } };
}
