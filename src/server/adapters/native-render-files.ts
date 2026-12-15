import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rm, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const hostRoot = "/tmp/virality-host-4k-v1";
export const defaultRenderScratchRoot = join(tmpdir(), "virality-render-work-v1");

async function prepareRoot(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const entry = await lstat(path);
  if (!entry.isDirectory() || (entry.mode & 0o022) !== 0 || entry.uid !== process.getuid?.()) {
    throw new Error("Native render root must be a safe directory owned by the worker.");
  }
}

async function tryLock(path: string): Promise<FileHandle | null> {
  const handle = await open(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try {
    if (!(await handle.stat()).isFile()) throw new Error("Native render lock is not a regular file.");
    const status = await new Promise<number | null>((resolve, reject) => {
      // flock locks the open file description. This process retains it after
      // the helper exits; encoding subprocesses also inherit the descriptors.
      const child = spawn("flock", ["-n", "-E", "73", "3"], {
        stdio: ["ignore", "ignore", "ignore", handle.fd]
      });
      child.once("error", reject);
      child.once("exit", resolve);
    });
    if (status === 0) return handle;
    if (status !== 73) throw new Error("Could not acquire the native render lock.");
    await handle.close();
    return null;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export function native4kConcurrency(value: string | undefined): number {
  if (value === undefined || value === "") return 1;
  if (!/^[1-4]$/u.test(value)) throw new Error("VIRALITY_4K_MAX_CONCURRENT must be an integer from 1 to 4.");
  return Number(value);
}

/** One host-wide limit on Linux, even when workers use different databases. */
export async function acquireNative4kSlot(limit: number, signal: AbortSignal, root = hostRoot): Promise<FileHandle> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4) throw new Error("Invalid native 4K slot limit.");
  await prepareRoot(root);
  const configLockPath = join(root, "configuration.lock");
  let config: FileHandle | null = null;
  while (!config) {
    signal.throwIfAborted();
    config = await tryLock(configLockPath);
    if (!config) await sleep(50, undefined, { signal });
  }
  try {
    const configPath = join(root, "limit");
    await writeFile(configPath, String(limit), { mode: 0o600, flag: "wx" }).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    });
    if ((await readFile(configPath, "utf8")).trim() !== String(limit)) {
      throw new Error("Native 4K workers disagree about this host's slot limit.");
    }
  } finally { await config.close(); }
  while (true) {
    signal.throwIfAborted();
    for (let i = 0; i < limit; i++) {
      signal.throwIfAborted();
      const slot = await tryLock(join(root, `slot-${i}.lock`));
      if (slot) return slot;
    }
    await sleep(100, undefined, { signal });
  }
}

export async function createRenderScratch(root: string): Promise<{ path: string; fd?: number; dispose(): Promise<void> }> {
  await prepareRoot(root);
  const path = await mkdtemp(join(root, "virality-render-"));
  let active: FileHandle | null = null;
  try {
    if (process.platform === "linux") {
      active = await tryLock(join(path, "active.lock"));
      if (!active) throw new Error("Could not lock new render scratch.");
    }
    return {
      path, fd: active?.fd,
      async dispose() {
        try { await rm(path, { recursive: true, force: true }); }
        finally { await active?.close(); }
      }
    };
  } catch (error) {
    await active?.close();
    await rm(path, { recursive: true, force: true });
    throw error;
  }
}

/** Only dedicated scratch jobs, never uploads or durable clip storage. */
export async function reapRenderScratch(root: string, now = Date.now(), minAgeMs = 60 * 60_000): Promise<number> {
  if (process.platform !== "linux") return 0;
  await prepareRoot(root);
  let removed = 0;
  for (const entry of (await readdir(root, { withFileTypes: true })).filter(
    entry => entry.isDirectory() && /^virality-render-[a-zA-Z0-9]{6}$/u.test(entry.name)
  ).slice(0, 128)) {
    const path = join(root, entry.name);
    const info = await lstat(path).catch(() => null);
    if (!info?.isDirectory() || info.mtimeMs > now - minAgeMs) continue;
    const lock = await tryLock(join(path, "active.lock")).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    if (!lock) continue;
    try { await rm(path, { recursive: true, force: true }); removed++; }
    finally { await lock.close(); }
  }
  return removed;
}

/** Retain job locks in native children even if their JS worker is killed. */
export function runLockedMediaCommand(executable: string, args: string[], options: {
  signal?: AbortSignal;
  lockFds?: readonly number[];
  timeoutMs?: number;
  maxBuffer: number;
}): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    const { signal, lockFds = [], timeoutMs, maxBuffer } = options;
    signal?.throwIfAborted();
    const child = spawn(executable, args, {
      shell: false, stdio: ["ignore", "pipe", "ignore", ...lockFds]
    });
    let bytes = 0;
    let terminated = false;
    const chunks: Buffer[] = [];
    const stop = () => { terminated = true; child.kill("SIGKILL"); };
    const timer = timeoutMs === undefined ? undefined : setTimeout(stop, timeoutMs);
    timer?.unref();
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    };
    child.stdout!.on("data", (buffer: Buffer) => {
      bytes += buffer.length;
      if (bytes > maxBuffer) stop();
      if (!terminated) chunks.push(buffer);
    });
    child.once("error", error => { cleanup(); reject(error); });
    child.once("close", code => {
      cleanup();
      if (terminated || code !== 0) reject(new Error("Native media command did not finish within its limits."));
      else resolve({ stdout: Buffer.concat(chunks).toString("utf8") });
    });
  });
}
