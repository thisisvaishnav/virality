const maxPreviewBytes = 8 * 1024 ** 2;
const defaultCapacity = 24 * 1024 ** 2;
const defaultTtlMs = 60_000;

/** Only delivered, watermarked previews. Owned by one mounted review panel. */
export class MomentPreviewCache {
  private readonly entries = new Map<string, { blob: Blob; expiresAt: number }>();
  private bytes = 0;

  constructor(private readonly capacity = defaultCapacity, private readonly ttlMs = defaultTtlMs,
    private readonly now = Date.now) {}

  private remove(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.bytes -= entry.blob.size;
    this.entries.delete(key);
  }

  sweep() {
    for (const [key, entry] of this.entries) if (entry.expiresAt <= this.now()) this.remove(key);
  }

  get(key: string): Blob | undefined {
    this.sweep();
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry?.blob;
  }

  put(key: string, blob: Blob) {
    this.sweep();
    this.remove(key);
    if (!blob.size || blob.size > Math.min(this.capacity, maxPreviewBytes)) return;
    while (this.bytes + blob.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.remove(oldest);
    }
    this.entries.set(key, { blob, expiresAt: this.now() + this.ttlMs });
    this.bytes += blob.size;
  }

  delete(key: string) { this.remove(key); }
  clear() { this.entries.clear(); this.bytes = 0; }
}
